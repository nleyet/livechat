//! Cœur de l'appli : reçoit tout ce qui arrive et décide quoi afficher.
//!
//! Une seule tâche possède l'état et traite les messages un par un. Les
//! fenêtres, Discord et l'icône près de l'horloge ne font que lui écrire.

use std::{sync::Arc, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::Shortcut;
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::{Instant, MissedTickBehavior, interval, sleep, sleep_until},
};

use crate::{
    config::{self, Config, Invite, Settings},
    crowd::{self, Viewers},
    discord::{self, Bot, Status},
    links::{Hosts, Resolver},
    media::{self, Found, Item, Kind},
    overlay::Overlay,
    queue::Queue,
    settings_window,
    shortcuts::{self, Command, Shortcuts},
    tray,
    updater::{self, Updater},
};

const DEVELOPER_PORTAL: &str = "https://discord.com/developers/applications";
/// Voir le salon + lire l'historique : le bot n'a besoin de rien d'autre.
const BOT_PERMISSIONS: u64 = (1 << 10) | (1 << 16);

const BANNER: Duration = Duration::from_millis(1500);
/// Le temps d'ouvrir la fenêtre des médias, sur un PC lent.
const BANNER_OPENING: Duration = Duration::from_secs(10);
/// Une touche maintenue se répète : elle ne doit pas mettre et enlever la pause.
const KEY_REPEAT: Duration = Duration::from_millis(400);
const CURSOR: Duration = Duration::from_millis(40);
/// Le temps que Discord ajoute l'aperçu d'un lien à un message.
const EMBED_WAIT: Duration = Duration::from_secs(3);
/// La fenêtre des médias utilise le moteur du navigateur, gourmand en mémoire :
/// on la ferme quand plus rien ne passe depuis un moment.
const OVERLAY_IDLE: Duration = Duration::from_secs(60);

#[derive(Debug)]
pub enum Message {
    /// Appel d'une page, avec de quoi lui répondre.
    Action { name: String, argument: Value, reply: oneshot::Sender<Value> },
    OpenSettings,
    SettingsClosed,
    TogglePause,
    Skip,
    Shortcut(Shortcut),
    /// L'appli se ferme ; répond quand Discord est prévenu.
    Quit(oneshot::Sender<()>),
    DisplaysChanged,
    Discord(discord::Event),
    Resolved(Vec<Item>),
    Update(updater::Event),
}

pub type Sender = mpsc::UnboundedSender<Message>;

/// Petit message montré à la place des médias.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Banner {
    /// « Les médias s'affichent ici ».
    Place,
    Paused,
    Resumed,
}

/// Options de lancement ; les tests remplacent Discord et les sites.
#[derive(Default)]
pub struct Options {
    pub hidden: bool,
    pub discord_api: Option<String>,
    pub hosts: Hosts,
    pub feed: Option<String>,
}

pub struct Core {
    app: AppHandle,
    config: Config,
    sender: Sender,
    discord_api: Option<String>,
    discord_events: mpsc::UnboundedSender<discord::Event>,
    bot: Option<Bot>,
    bot_state: discord::State,
    queue: Queue,
    /// Messages dont les liens sont résolus un par un, dans l'ordre du salon.
    incoming: mpsc::UnboundedSender<Vec<Found>>,
    overlay: Overlay,
    banner: Option<(Banner, Instant)>,
    shortcuts: Shortcuts,
    pause_pressed: Option<Instant>,
    /// Code du média à l'écran, pour dire aux autres applis qu'on le regarde.
    watching: watch::Sender<Option<String>>,
    /// Salon écouté, dont la connexion a besoin pour trier les messages privés.
    listening: watch::Sender<Option<String>>,
    viewers: Option<Viewers>,
    idle_since: Option<Instant>,
    updater: Updater,
}

impl Core {
    pub fn start(app: AppHandle, config: Config, options: Options, sender: Sender, messages: mpsc::UnboundedReceiver<Message>) {
        let (discord_events, mut events) = mpsc::unbounded_channel();
        let forward = sender.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(event) = events.recv().await {
                let _ = forward.send(Message::Discord(event));
            }
        });
        let (incoming, received) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(resolve_links(Resolver::new(options.hosts), received, sender.clone()));

        let core = Self {
            overlay: Overlay::new(app.clone()),
            updater: Updater::new(options.feed, sender.clone()),
            bot_state: discord::State::default(),
            queue: Queue::default(),
            discord_api: options.discord_api,
            bot: None,
            banner: None,
            shortcuts: Shortcuts::new(app.clone()),
            pause_pressed: None,
            watching: watch::Sender::default(),
            listening: watch::Sender::default(),
            viewers: None,
            idle_since: None,
            app,
            config,
            sender,
            discord_events,
            incoming,
        };
        tauri::async_runtime::spawn(core.run(options.hidden, messages));
    }

    async fn run(mut self, hidden: bool, mut messages: mpsc::UnboundedReceiver<Message>) {
        self.shortcuts.apply(&self.config.values);
        self.connect();
        self.updater.check();
        if self.config.values.autostart {
            set_autostart(true); // le programme a pu changer de place
        }
        if !hidden || self.config.token().is_none() || self.config.values.reopen_settings {
            self.open_settings();
        }
        if self.config.values.reopen_settings {
            self.config.update(&json!({ "reopenSettings": false }));
        }
        self.publish();

        let mut cursor = interval(CURSOR);
        cursor.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut update_check = interval(updater::CHECK_EVERY);
        update_check.tick().await; // la première recherche est déjà lancée
        loop {
            let close_at = self.idle_since.map(|since| since + OVERLAY_IDLE);
            let next_deadline = self.banner.map(|(_, until)| until).or(close_at);
            tokio::select! {
                message = messages.recv() => match message {
                    Some(message) => self.handle(message),
                    None => return,
                },
                _ = cursor.tick(), if self.queue.current.is_some() => {
                    let current = self.queue.current.as_ref().map(|item| item.id);
                    if self.overlay.watch_cursor(current) {
                        self.skip();
                    }
                }
                _ = update_check.tick() => self.updater.check(),
                () = sleep_until(next_deadline.unwrap_or_else(Instant::now)), if next_deadline.is_some() => {
                    if self.banner.take().is_some() {
                        self.overlay.send("banner", &Value::Null);
                        if self.queue.current.is_none() {
                            self.hide();
                        }
                    } else {
                        self.idle_since = None;
                        self.overlay.close();
                    }
                }
            }
        }
    }

    fn handle(&mut self, message: Message) {
        match message {
            Message::Action { name, argument, reply } => {
                let answer = self.action(&name, argument);
                let _ = reply.send(answer);
            }
            Message::OpenSettings => self.open_settings(),
            Message::SettingsClosed => {
                self.shortcuts.apply(&self.config.values); // fermée en plein choix d'un raccourci
                self.install_if_idle();
            }
            Message::TogglePause => self.toggle_pause(),
            Message::Skip => self.skip(),
            Message::Shortcut(pressed) => match self.shortcuts.command(&pressed) {
                Some(Command::Skip) => self.skip(),
                Some(Command::Pause) => {
                    let last = self.pause_pressed.replace(Instant::now());
                    if last.is_none_or(|at| at.elapsed() > KEY_REPEAT) {
                        self.toggle_pause();
                    }
                }
                None => {}
            },
            Message::Quit(done) => {
                let bot = self.bot.take();
                tauri::async_runtime::spawn(async move {
                    if let Some(bot) = bot {
                        bot.close().await;
                    }
                    crowd::leave().await;
                    let _ = done.send(());
                });
            }
            Message::DisplaysChanged => {
                if self.queue.current.is_some() {
                    self.overlay.raise(&self.config.values);
                }
                self.publish();
            }
            Message::Discord(discord::Event::State(state)) => {
                // Un dernier message peut arriver juste après une déconnexion.
                if self.bot.is_some() {
                    self.bot_state = state;
                    self.publish();
                }
            }
            Message::Discord(discord::Event::Media { channel_id, found }) => {
                if self.bot.is_some() && self.config.values.channel_id.as_ref() == Some(&channel_id) {
                    self.receive(found);
                }
            }
            Message::Discord(discord::Event::Viewers(viewers)) => {
                self.viewers = Some(viewers);
                self.send_viewers();
            }
            Message::Resolved(items) => self.play_later(items),
            Message::Update(event) => {
                if self.updater.apply(event) {
                    self.install_now();
                } else {
                    self.install_if_idle();
                }
                self.publish();
            }
        }
    }

    /* ---------- Réception et lecture ---------- */

    /// `found` : les médias d'un seul message, dont un seul sera joué.
    fn receive(&mut self, found: Vec<Found>) {
        // Un aperçu de lien ajouté après coup ne fait pas un deuxième média.
        if found.first().is_some_and(|f| self.queue.has_media_from(&f.item.message_id)) {
            return;
        }
        let show_text = self.config.values.show_text;
        let fresh: Vec<Found> = found.into_iter().filter(|f| self.queue.remember(&f.key)).collect();
        // Le texte se décide ici, les liens et les délais dans `resolve_links`.
        let wanted: Vec<Found> = fresh.into_iter().filter(|f| show_text || f.item.kind != Kind::Text).collect();
        if !wanted.is_empty() {
            let _ = self.incoming.send(wanted);
        }
    }

    fn play_later(&mut self, items: Vec<Item>) {
        let Settings { paused, show_text, .. } = self.config.values;
        // En pause, on oublie les médias au lieu de tout déverser à la reprise.
        if paused {
            return;
        }
        let items = items
            .into_iter()
            .filter(|item| item.kind != Kind::Text || (show_text && !item.text_of_media(&self.queue)))
            .collect();
        if self.queue.push(items) {
            self.show_current();
        } else {
            self.send_waiting();
        }
    }

    fn show_current(&mut self) {
        if let Some(item) = &self.queue.current {
            self.idle_since = None;
            if self.banner.take().is_some() {
                self.overlay.send("banner", &Value::Null);
            }
            if self.overlay.is_ready() {
                self.overlay.raise(&self.config.values);
                self.overlay.send("play", &json!(item));
            } else {
                self.overlay.open(&self.config.values); // `overlay-ready` lancera la lecture
            }
            self.send_waiting();
            self.send_viewers();
        } else {
            self.hide();
        }
        let tag = self.queue.current.as_ref().and_then(|item| item.tag.clone());
        self.watching.send_if_modified(|known| std::mem::replace(known, tag.clone()) != tag);
        self.publish();
    }

    fn hide(&mut self) {
        self.overlay.send("stop", &Value::Null);
        self.overlay.hide();
        self.idle_since = Some(Instant::now());
        self.install_if_idle();
    }

    fn send_waiting(&self) {
        self.overlay.send("waiting", &json!(self.queue.len()));
    }

    /// Le nombre arrive quelques secondes après le début, et seulement si on est connecté.
    fn send_viewers(&self) {
        let tag = self.queue.current.as_ref().and_then(|item| item.tag.as_ref());
        let count = self.viewers.as_ref().filter(|v| Some(&v.tag) == tag).map(|v| v.count);
        self.overlay.send("viewers", &json!(count));
    }

    /// Depuis le clavier ou l'icône, rien ne montre l'état : un petit message le dit.
    fn toggle_pause(&mut self) {
        let paused = !self.config.values.paused;
        self.apply(json!({ "paused": paused }));
        self.show_banner(if paused { Banner::Paused } else { Banner::Resumed });
    }

    fn skip(&mut self) {
        if self.queue.current.is_some() {
            self.queue.advance();
            self.show_current();
        }
    }

    fn overlay_ready(&mut self) {
        self.overlay.set_ready();
        self.send_settings();
        if self.queue.current.is_some() {
            self.show_current();
        } else if let Some((banner, _)) = self.banner {
            self.show_banner(banner);
        }
    }

    fn send_settings(&self) {
        self.overlay.send("settings", &json!(self.config.values));
    }

    fn show_banner(&mut self, banner: Banner) {
        if self.queue.current.is_some() {
            return self.overlay.raise(&self.config.values);
        }
        self.idle_since = None;
        let ready = self.overlay.is_ready();
        self.banner = Some((banner, Instant::now() + if ready { BANNER } else { BANNER_OPENING }));
        if ready {
            self.overlay.raise(&self.config.values);
            self.overlay.send("banner", &json!(banner));
        } else {
            self.overlay.open(&self.config.values);
        }
    }

    fn play_test(&mut self) {
        self.play_later(vec![Item {
            sources: vec!["test.mp4".into()],
            author: "LiveChat".into(),
            avatar: Some("icon.png".into()),
            origin: Some(media::SENT.into()),
            text: "Voilà ce que ça donne quand quelqu'un poste une vidéo".into(),
            ..Item::default()
        }]);
    }

    /* ---------- Actions de l'interface ---------- */

    fn action(&mut self, name: &str, argument: Value) -> Value {
        match name {
            "state" => return self.describe(),
            "update" => self.update_from_user(argument),
            "connect" => return self.connect_with(argument.as_str().unwrap_or_default().trim()),
            "disconnect" => {
                self.config.set_token(None);
                self.queue.clear();
                self.show_current();
                self.apply(json!({ "guest": false, "guildId": null, "channelId": null }));
                self.connect();
                tauri::async_runtime::spawn(crowd::leave());
            }
            "retry" => self.connect(),
            "updateApp" => {
                if self.updater.update_now() {
                    self.install_now();
                }
                self.publish();
            }
            "test" => self.play_test(),
            "skip" => self.skip(),
            "chooseShortcut" => {
                // Tant qu'un raccourci est pris, la page ne voit pas ses touches.
                if argument == true {
                    self.shortcuts.suspend();
                } else {
                    self.shortcuts.apply(&self.config.values);
                }
            }
            "setShortcut" => return self.set_shortcut(&argument),
            "copyInvite" => {
                let copied = self.invite().is_some_and(|code| {
                    arboard::Clipboard::new().and_then(|mut clipboard| clipboard.set_text(code)).is_ok()
                });
                return json!(copied);
            }
            #[cfg(feature = "test-port")]
            "invite" => return json!(self.invite()),
            "openPortal" => open_link(DEVELOPER_PORTAL),
            "addToServer" => {
                if let (Some(id), false) = (&self.bot_state.application_id, self.config.values.guest) {
                    open_link(&format!(
                        "https://discord.com/oauth2/authorize?client_id={id}&scope=bot&permissions={BOT_PERMISSIONS}"
                    ));
                }
            }
            "overlayReady" => self.overlay_ready(),
            "done" => {
                if argument.as_u64().is_some_and(|id| self.queue.is_current(id)) {
                    self.skip();
                }
            }
            "card" => self.overlay.set_card(&argument),
            _ => {}
        }
        Value::Null
    }

    /// Réglages venant de l'interface : un invité ne choisit pas le salon.
    fn update_from_user(&mut self, mut patch: Value) {
        let Some(fields) = patch.as_object_mut() else { return };
        for key in ["guest", "triedUpdate", "reopenSettings", "instance", "skipShortcut", "pauseShortcut"] {
            fields.remove(key);
        }
        if self.config.values.guest {
            fields.remove("guildId");
            fields.remove("channelId");
        }
        self.apply(patch);
    }

    fn set_shortcut(&mut self, argument: &Value) -> Value {
        let Ok(command) = Command::deserialize(&argument["command"]) else { return Value::Null };
        let keys = argument["keys"].as_str().unwrap_or_default();
        let before = self.config.values.clone();
        let mut result = shortcuts::check(command, keys, &before);
        if result.is_ok() {
            self.config.update(&json!({ command.setting(): keys }));
        }
        self.shortcuts.apply(&self.config.values);
        if result.is_ok() && !keys.is_empty() && !self.shortcuts.is_active(command) {
            result = Err("Une autre appli utilise déjà ce raccourci.");
            let old = &json!(before)[command.setting()];
            self.config.update(&json!({ command.setting(): old }));
            self.shortcuts.apply(&self.config.values);
        }
        self.publish();
        json!({ "error": result.err() })
    }

    fn apply(&mut self, patch: Value) {
        let before = self.config.values.clone();
        self.config.update(&patch);
        let now = &self.config.values;
        let moved = (before.corner, before.size, before.margin, &before.display) != (now.corner, now.size, now.margin, &now.display);
        let paused = now.paused && !before.paused;
        if before.autostart != now.autostart {
            set_autostart(now.autostart);
        }
        self.send_settings();
        if paused {
            self.queue.clear();
            self.show_current();
        }
        if moved {
            self.show_banner(Banner::Place);
        }
        self.publish();
    }

    fn connect_with(&mut self, text: &str) -> Value {
        if text.is_empty() {
            return json!({ "error": "Colle un code ou la clé du bot." });
        }
        let invite = Invite::decode(text);
        if invite.is_none() && config::looks_like_invite(text) {
            return json!({ "error": "Ce code est incomplet. Recopie-le en entier." });
        }
        match invite {
            Some(Invite { token, guild_id, channel_id }) => {
                self.config.set_token(Some(token));
                self.apply(json!({ "guest": true, "guildId": guild_id, "channelId": channel_id }));
            }
            None => {
                self.config.set_token(Some(text.into()));
                self.apply(json!({ "guest": false, "guildId": null, "channelId": null }));
            }
        }
        self.connect();
        json!({})
    }

    /// (Re)lance la connexion avec la clé enregistrée, s'il y en a une.
    fn connect(&mut self) {
        self.bot = None; // coupe l'ancienne avant d'ouvrir la nouvelle
        self.bot_state = discord::State::default();
        if self.config.values.instance.is_none() {
            self.config.update(&json!({ "instance": crowd::new_instance() }));
        }
        if let (Some(token), Some(instance)) = (self.config.token(), self.config.values.instance.clone()) {
            self.bot_state.status = Status::Connecting;
            self.bot = Some(Bot::connect(
                token.into(),
                instance,
                self.watching.subscribe(),
                self.listening.subscribe(),
                self.discord_api.clone(),
                self.discord_events.clone(),
            ));
        }
        self.publish();
    }

    fn invite(&self) -> Option<String> {
        let Settings { guest, guild_id, channel_id, .. } = &self.config.values;
        if *guest {
            return None;
        }
        let invite =
            Invite { token: self.config.token()?.into(), guild_id: guild_id.clone()?, channel_id: channel_id.clone()? };
        Some(invite.encode())
    }

    /* ---------- État montré à l'écran ---------- */

    fn open_settings(&mut self) {
        settings_window::open(&self.app, &self.sender);
    }

    fn describe(&self) -> Value {
        json!({
            "settings": self.config.values,
            "hasToken": self.config.token().is_some(),
            "bot": self.bot_state,
            "playing": self.queue.current.is_some(),
            "waiting": self.queue.len(),
            "app": self.updater.describe(),
            "display": self.overlay.display(&self.config.values),
            "displays": self.overlay.displays(),
            "shortcuts": self.shortcuts.describe(&self.config.values),
        })
    }

    fn publish(&self) {
        self.listening.send_replace(self.config.values.channel_id.clone());
        settings_window::send(&self.app, &self.describe());
        tray::refresh(&self.app, self.config.values.paused, self.queue.current.is_some(), self.bot_state.status);
    }

    /* ---------- Mise à jour ---------- */

    fn install_if_idle(&mut self) {
        let idle = self.queue.current.is_none() && !settings_window::is_open(&self.app);
        let Some(version) = self.updater.ready_version().filter(|_| idle) else { return };
        // Une installation qui échoue ne doit pas relancer l'appli en boucle : on
        // n'essaie qu'une fois par version, sauf si quelqu'un clique sur le bouton.
        if self.config.values.tried_update.as_ref() != Some(&version) {
            self.config.update(&json!({ "triedUpdate": version }));
            self.updater.install(&self.app);
        }
    }

    fn install_now(&mut self) {
        let Some(version) = self.updater.ready_version() else { return };
        self.config.update(&json!({ "triedUpdate": version, "reopenSettings": true }));
        self.updater.install(&self.app);
    }
}

impl Item {
    /// Vrai pour le texte d'un message dont le média est arrivé entre-temps.
    fn text_of_media(&self, queue: &Queue) -> bool {
        self.tweet.is_none() && queue.has_media_from(&self.message_id)
    }
}

async fn resolve_links(resolver: Resolver, mut received: mpsc::UnboundedReceiver<Vec<Found>>, sender: Sender) {
    let resolver = Arc::new(resolver);
    while let Some(found) = received.recv().await {
        let mut played = None;
        let mut text = None;
        for Found { item, link, may_embed, .. } in found {
            let Some(link) = link else {
                if may_embed {
                    sleep(EMBED_WAIT).await;
                }
                played = Some(item);
                break;
            };
            played = resolver.resolve(&link, &item).await.into_iter().next();
            if played.is_some() {
                break;
            }
            // Le lien ne répond pas : on essaie le média suivant, sinon le texte.
            if !item.text.is_empty() {
                text = Some(Item { kind: Kind::Text, message_id: String::new(), origin: None, ..item });
            }
        }
        let items = played.or(text).into_iter().collect();
        let _ = sender.send(Message::Resolved(items));
    }
}

fn open_link(url: &str) {
    if let Err(error) = open::that_detached(url) {
        eprintln!("Ouverture de {url} : {error}");
    }
}

fn set_autostart(enabled: bool) {
    // Une AppImage se lance par son fichier, pas par le programme extrait dedans.
    let program = std::env::var_os("APPIMAGE").map(Into::into).or_else(|| std::env::current_exe().ok());
    let Some(program) = program else { return };
    let launch = auto_launch::AutoLaunchBuilder::new()
        .set_app_name("LiveChat")
        .set_app_path(&program.to_string_lossy())
        .set_args(&["--hidden"])
        .build();
    let done = launch.and_then(|launch| if enabled { launch.enable() } else { launch.disable() });
    if let Err(error) = done {
        eprintln!("Lancement au démarrage : {error}");
    }
}

/// Transmet un message au cœur, depuis n'importe où.
pub fn send(app: &AppHandle, message: Message) {
    let _ = app.state::<Sender>().send(message);
}
