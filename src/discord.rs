//! Connexion à Discord : juste ce qu'il faut pour écouter les messages.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::{Duration, SystemTime},
};

use futures_util::{SinkExt, StreamExt};
use regex::Regex;
use serde::Serialize;
use serde_json::{Value, json};
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
    time::{Instant, interval_at, sleep, timeout},
};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{
        Message,
        protocol::{CloseFrame, frame::coding::CloseCode},
    },
};

use crate::{
    crowd::{self, Viewers},
    media::{self, Found},
};

const API: &str = "https://discord.com/api";
pub const USER_AGENT: &str = concat!("DiscordBot (https://github.com/nleyet/livechat, ", env!("CARGO_PKG_VERSION"), ")");
const RETRY: Duration = Duration::from_secs(15);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// Un aperçu de lien arrive dans les secondes qui suivent le message. Au-delà,
/// une modification d'un vieux message ne doit rien relancer à l'écran.
const EMBED_WINDOW: Duration = Duration::from_secs(60);
const DISCORD_EPOCH_MS: u64 = 1_420_070_400_000;

/// Serveurs, messages des serveurs, messages privés et contenu des messages.
const INTENTS: u64 = 1 | (1 << 9) | (1 << 12) | (1 << 15);
const MEMBER_TIMEOUT: Duration = Duration::from_secs(5);
/// Durée pendant laquelle on ne redemande pas les rôles de quelqu'un.
const MEMBER_MEMORY: Duration = Duration::from_secs(300);
const ADMINISTRATOR: u64 = 1 << 3;
const VIEW_CHANNEL: u64 = 1 << 10;
/// Salons où l'on peut écrire : textuel, vocal, annonces et conférence.
const TEXT_CHANNELS: [u64; 4] = [0, 2, 5, 13];
/// Vrais messages : normal, réponse et commandes. Le reste vient de Discord
/// (arrivées, épingles…).
const REAL_MESSAGES: [u64; 4] = [0, 19, 20, 23];

const BAD_TOKEN: &str = "Discord refuse la clé du bot. Vérifie que tu l'as copiée en entier, ou génère-en une nouvelle.";
const MISSING_INTENT: &str = "Il manque une autorisation au bot. Sur le portail Discord, page « Bot », active « Message Content Intent » puis reconnecte-toi.";
const UNREACHABLE: &str = "Discord est injoignable, nouvel essai dans quelques secondes.";

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    #[default]
    Off,
    Connecting,
    Ready,
    Error,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ChannelInfo {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct GuildInfo {
    pub id: String,
    pub name: String,
    pub channels: Vec<ChannelInfo>,
}

/// Ce que l'interface montre de la connexion.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub status: Status,
    pub problem: Option<&'static str>,
    pub bot_name: Option<String>,
    pub application_id: Option<String>,
    pub guilds: Vec<GuildInfo>,
    /// Applis ouvertes avec ce bot, une fois comptées.
    pub people: Option<usize>,
}

#[derive(Debug)]
pub enum Event {
    State(State),
    Media { channel_id: String, found: Vec<Found> },
    Viewers(Viewers),
}

/// Tâche de connexion ; elle dit au revoir à Discord et s'arrête quand on la lâche.
pub struct Bot {
    task: tauri::async_runtime::JoinHandle<()>,
    alive: watch::Sender<()>,
}

impl Bot {
    /// `api` : adresse de Discord, remplacée pendant les tests.
    pub fn connect(
        token: String,
        instance: String,
        watching: watch::Receiver<Option<String>>,
        listening: watch::Receiver<Option<String>>,
        api: Option<String>,
        events: mpsc::UnboundedSender<Event>,
    ) -> Self {
        let (alive, stop) = watch::channel(());
        let connection = Connection {
            token,
            stop,
            instance,
            watching,
            listening,
            members: HashMap::new(),
            api: api.unwrap_or_else(|| API.into()),
            events,
            state: State { status: Status::Connecting, ..State::default() },
            session: None,
            sequence: None,
            user_id: String::new(),
            guilds: HashMap::new(),
            expected: HashSet::new(),
            people: watch::Sender::default(),
            crowd: JoinSet::new(),
        };
        Self { task: tauri::async_runtime::spawn(connection.run()), alive }
    }

    /// Attend que Discord soit prévenu, avant de quitter.
    pub async fn close(self) {
        drop(self.alive);
        let _ = self.task.await;
    }
}

struct Guild {
    name: String,
    owner_id: String,
    roles: HashMap<String, Role>,
    channels: HashMap<String, Channel>,
    /// Rôles du bot sur ce serveur.
    own_roles: Vec<String>,
}

struct Role {
    name: String,
    permissions: u64,
}

struct Channel {
    name: String,
    kind: u64,
    position: i64,
    parent: Option<String>,
    overwrites: Vec<Overwrite>,
}

struct Overwrite {
    id: String,
    allow: u64,
    deny: u64,
}

fn string(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

fn bits(value: &Value) -> u64 {
    value.as_str().and_then(|s| s.parse().ok()).unwrap_or(0)
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

impl Guild {
    fn new(data: &Value, user_id: &str) -> Self {
        let own = list(&data["members"]).iter().find(|m| m["user"]["id"] == user_id);
        Self {
            name: string(&data["name"]),
            owner_id: string(&data["owner_id"]),
            roles: list(&data["roles"]).iter().map(|r| (string(&r["id"]), Role::new(r))).collect(),
            channels: list(&data["channels"]).iter().map(|c| (string(&c["id"]), Channel::new(c))).collect(),
            own_roles: own.map(|m| list(&m["roles"]).iter().map(string).collect()).unwrap_or_default(),
        }
    }

    /// https://discord.com/developers/docs/topics/permissions#permission-overwrites
    fn can_view(&self, guild_id: &str, user_id: &str, roles: &[String], channel: &Channel) -> bool {
        if self.owner_id == user_id {
            return true;
        }
        let of_role = |id: &str| self.roles.get(id).map_or(0, |r| r.permissions);
        let mut allowed = roles.iter().fold(of_role(guild_id), |sum, id| sum | of_role(id));
        if allowed & ADMINISTRATOR != 0 {
            return true;
        }
        let mut apply = |concerns: &dyn Fn(&str) -> bool| {
            let matching = channel.overwrites.iter().filter(|o| concerns(&o.id));
            let (allow, deny) = matching.fold((0, 0), |(allow, deny), o| (allow | o.allow, deny | o.deny));
            allowed = (allowed & !deny) | allow;
        };
        apply(&|id| id == guild_id);
        apply(&|id| roles.iter().any(|role| role == id));
        apply(&|id| id == user_id);
        allowed & VIEW_CHANNEL != 0
    }

    fn describe(&self, id: &str, user_id: &str) -> GuildInfo {
        let mut channels: Vec<_> = self
            .channels
            .iter()
            .filter(|(_, c)| TEXT_CHANNELS.contains(&c.kind) && self.can_view(id, user_id, &self.own_roles, c))
            .collect();
        let category = |c: &Channel| c.parent.as_ref().and_then(|p| self.channels.get(p)).map_or(-1, |p| p.position);
        channels.sort_by_key(|(id, c)| (category(c), c.position, *id));
        GuildInfo {
            id: id.to_owned(),
            name: self.name.clone(),
            channels: channels.into_iter().map(|(id, c)| ChannelInfo { id: id.clone(), name: c.name.clone() }).collect(),
        }
    }
}

impl Role {
    fn new(data: &Value) -> Self {
        Self { name: string(&data["name"]), permissions: bits(&data["permissions"]) }
    }
}

impl Channel {
    fn new(data: &Value) -> Self {
        let overwrite = |o: &Value| Overwrite { id: string(&o["id"]), allow: bits(&o["allow"]), deny: bits(&o["deny"]) };
        Self {
            name: string(&data["name"]),
            kind: data["type"].as_u64().unwrap_or(u64::MAX),
            position: data["position"].as_i64().unwrap_or(0),
            parent: data["parent_id"].as_str().map(Into::into),
            overwrites: list(&data["permission_overwrites"]).iter().map(overwrite).collect(),
        }
    }
}

enum End {
    /// Coupure passagère : on reprend tout de suite.
    Reconnect,
    /// Discord ne répond pas : on attend un peu.
    Unreachable,
    /// Inutile de réessayer sans l'aide de quelqu'un.
    Fatal(&'static str),
}

struct Session {
    id: String,
    url: String,
}

struct Connection {
    token: String,
    /// Échoue dès que le `Bot` est lâché.
    stop: watch::Receiver<()>,
    api: String,
    events: mpsc::UnboundedSender<Event>,
    state: State,
    session: Option<Session>,
    sequence: Option<u64>,
    user_id: String,
    guilds: HashMap<String, Guild>,
    /// Serveurs annoncés dont la description n'est pas encore arrivée.
    expected: HashSet<String>,
    instance: String,
    /// Code du média à l'écran.
    watching: watch::Receiver<Option<String>>,
    /// Salon écouté : seuls ceux qui le voient peuvent aussi écrire au bot en privé.
    listening: watch::Receiver<Option<String>>,
    /// Membres déjà demandés à Discord ; `None` s'ils ne sont pas sur le serveur.
    members: HashMap<(String, String), (Instant, Option<Value>)>,
    people: watch::Sender<Option<usize>>,
    /// Compte les applis ouvertes ; s'arrête avec la connexion.
    crowd: JoinSet<()>,
}

impl Connection {
    async fn run(mut self) {
        self.publish();
        while !self.stopped() {
            let end = self.listen().await;
            if self.stopped() {
                return;
            }
            match end {
                End::Reconnect => {
                    self.set_status(Status::Connecting, None);
                    // Discord demande d'étaler les reconnexions.
                    self.pause(Duration::from_millis(1000 + rand::random_range(0..2000))).await;
                }
                End::Unreachable => {
                    // Typiquement : le PC vient de démarrer et n'a pas encore de réseau.
                    self.set_status(Status::Connecting, Some(UNREACHABLE));
                    self.pause(RETRY).await;
                }
                End::Fatal(problem) => return self.set_status(Status::Error, Some(problem)),
            }
        }
    }

    fn stopped(&self) -> bool {
        self.stop.has_changed().is_err()
    }

    async fn pause(&mut self, duration: Duration) {
        let _ = timeout(duration, self.stop.changed()).await;
    }

    fn set_status(&mut self, status: Status, problem: Option<&'static str>) {
        self.state.status = status;
        self.state.problem = problem;
        self.publish();
    }

    fn publish(&mut self) {
        let mut guilds: Vec<_> = self.guilds.iter().map(|(id, guild)| guild.describe(id, &self.user_id)).collect();
        guilds.sort_by_key(|g| (g.name.to_lowercase(), g.id.clone()));
        self.state.guilds = if self.state.status == Status::Ready { guilds } else { Vec::new() };
        if !self.stopped() {
            let _ = self.events.send(Event::State(self.state.clone()));
        }
    }

    /// Adresse de connexion, qui sert aussi à vérifier la clé.
    async fn gateway(&self) -> Result<String, End> {
        let client = reqwest::Client::builder().timeout(CONNECT_TIMEOUT).build().map_err(|_| End::Unreachable)?;
        let request = client
            .get(format!("{}/v10/gateway/bot", self.api))
            .header("authorization", format!("Bot {}", self.token))
            .header("user-agent", USER_AGENT);
        // Une clé avec des caractères interdits dans un en-tête est forcément fausse.
        let request = request.build().map_err(|_| End::Fatal(BAD_TOKEN))?;
        let response = client.execute(request).await.map_err(|_| End::Unreachable)?;
        if response.status() == 401 {
            return Err(End::Fatal(BAD_TOKEN));
        }
        let answer: Value = response.json().await.map_err(|_| End::Unreachable)?;
        answer["url"].as_str().map(Into::into).ok_or(End::Unreachable)
    }

    /// Une connexion, de l'ouverture à la coupure.
    async fn listen(&mut self) -> End {
        let url = match &self.session {
            Some(session) => session.url.clone(),
            None => match self.gateway().await {
                Ok(url) => url,
                Err(end) => return end,
            },
        };
        let url = format!("{}/?v=10&encoding=json", url.trim_end_matches('/'));
        let Ok(Ok((mut socket, _))) = timeout(CONNECT_TIMEOUT, connect_async(url)).await else {
            self.session = None;
            return End::Unreachable;
        };

        let mut heartbeat = interval_at(Instant::now() + CONNECT_TIMEOUT, CONNECT_TIMEOUT);
        let mut greeted = false;
        let mut acknowledged = true;
        // On attend tous les serveurs avant d'afficher la liste, mais pas trop :
        // Discord en annonce parfois qui sont en panne.
        let guilds_deadline = sleep(Duration::from_secs(3600));
        tokio::pin!(guilds_deadline);
        let mut people = self.people.subscribe();
        let mut accepted = false;

        loop {
            let message = tokio::select! {
                _ = self.stop.changed() => {
                    self.crowd.abort_all();
                    // Sans ce code, Discord garderait le bot en ligne, avec son ancien
                    // statut, pendant plusieurs minutes.
                    let bye = CloseFrame { code: CloseCode::Normal, reason: "".into() };
                    let _ = timeout(Duration::from_secs(1), socket.close(Some(bye))).await;
                    return End::Reconnect;
                }
                _ = heartbeat.tick() => {
                    if !greeted || !acknowledged {
                        return End::Reconnect;
                    }
                    acknowledged = false;
                    let beat = json!({ "op": 1, "d": self.sequence });
                    if socket.send(Message::text(beat.to_string())).await.is_err() {
                        return End::Reconnect;
                    }
                    continue;
                }
                () = &mut guilds_deadline, if !self.expected.is_empty() => {
                    self.expected.clear();
                    self.set_status(Status::Ready, None);
                    continue;
                }
                Ok(()) = people.changed() => {
                    self.state.people = *people.borrow_and_update();
                    self.publish();
                    // Discord coupe si on lui parle avant READY, qui enverra alors le statut.
                    if accepted && socket.send(self.presence()).await.is_err() {
                        return End::Reconnect;
                    }
                    continue;
                }
                message = socket.next() => message,
            };
            let text = match message {
                Some(Ok(Message::Text(text))) => text,
                Some(Ok(Message::Close(frame))) => {
                    let code = frame.map_or(1006, |f| u16::from(f.code));
                    return match code {
                        4004 => End::Fatal(BAD_TOKEN),
                        4013 | 4014 => End::Fatal(MISSING_INTENT),
                        4007 | 4009 => {
                            self.session = None;
                            End::Reconnect
                        }
                        _ => End::Reconnect,
                    };
                }
                Some(Ok(_)) => continue,
                Some(Err(_)) | None => return End::Reconnect,
            };
            let Ok(payload) = serde_json::from_str::<Value>(&text) else { continue };
            let data = &payload["d"];
            match payload["op"].as_u64() {
                Some(0) => {
                    self.sequence = payload["s"].as_u64().or(self.sequence);
                    let name = payload["t"].as_str().unwrap_or_default();
                    if name == "READY" {
                        guilds_deadline.as_mut().reset(Instant::now() + Duration::from_secs(10));
                    }
                    match name {
                        "MESSAGE_CREATE" => self.message(data).await,
                        "MESSAGE_UPDATE" if is_recent(data) => self.message(data).await,
                        _ => self.dispatch(name, data),
                    }
                    if matches!(name, "READY" | "RESUMED") {
                        accepted = true;
                        self.count_people();
                        if self.state.people.is_some() && socket.send(self.presence()).await.is_err() {
                            return End::Reconnect;
                        }
                    }
                }
                Some(1) => {
                    let beat = json!({ "op": 1, "d": self.sequence });
                    if socket.send(Message::text(beat.to_string())).await.is_err() {
                        return End::Reconnect;
                    }
                }
                Some(7) => return End::Reconnect,
                Some(9) => {
                    if data.as_bool() != Some(true) {
                        self.session = None;
                    }
                    return End::Reconnect;
                }
                Some(10) => {
                    greeted = true;
                    let period = Duration::from_millis(data["heartbeat_interval"].as_u64().unwrap_or(41_250).max(1000));
                    heartbeat = interval_at(Instant::now() + period.mul_f64(rand::random()), period);
                    if socket.send(Message::text(self.hello().to_string())).await.is_err() {
                        return End::Reconnect;
                    }
                }
                Some(11) => acknowledged = true,
                _ => {}
            }
        }
    }

    fn hello(&self) -> Value {
        match &self.session {
            Some(session) => json!({ "op": 6, "d": { "token": self.token, "session_id": session.id, "seq": self.sequence } }),
            None => json!({ "op": 2, "d": {
                "token": self.token,
                "intents": INTENTS,
                "properties": { "os": std::env::consts::OS, "browser": "livechat", "device": "livechat" },
            } }),
        }
    }

    fn count_people(&mut self) {
        let Some(application_id) = self.state.application_id.clone().filter(|_| self.crowd.is_empty()) else { return };
        let (api, token, instance) = (self.api.clone(), self.token.clone(), self.instance.clone());
        let access = crowd::Access { api, token, application_id, instance, watching: self.watching.clone() };
        let (sender, mut viewers) = mpsc::unbounded_channel();
        let events = self.events.clone();
        self.crowd.spawn(crowd::watch(access, self.people.clone(), sender));
        self.crowd.spawn(async move {
            while let Some(viewers) = viewers.recv().await {
                let _ = events.send(Event::Viewers(viewers));
            }
        });
    }

    /// Statut du bot dans la liste des membres. Toutes les applis donnent le même.
    fn presence(&self) -> Message {
        let text = crowd::describe(self.state.people.unwrap_or(1));
        let activity = json!({ "name": "Custom Status", "type": 4, "state": text });
        let presence = json!({ "op": 3, "d": { "since": null, "activities": [activity], "status": "online", "afk": false } });
        Message::text(presence.to_string())
    }

    fn dispatch(&mut self, name: &str, data: &Value) {
        let guild_id = data["guild_id"].as_str().unwrap_or_default();
        match name {
            "READY" => {
                self.user_id = string(&data["user"]["id"]);
                self.state.bot_name = data["user"]["username"].as_str().map(Into::into);
                self.state.application_id = data["application"]["id"].as_str().map(Into::into);
                self.session = Some(Session { id: string(&data["session_id"]), url: string(&data["resume_gateway_url"]) });
                self.guilds.clear();
                self.expected = list(&data["guilds"]).iter().map(|g| string(&g["id"])).collect();
                if self.expected.is_empty() {
                    self.set_status(Status::Ready, None);
                }
                return;
            }
            "RESUMED" => return self.set_status(Status::Ready, None),
            "GUILD_CREATE" => {
                let id = string(&data["id"]);
                self.guilds.insert(id.clone(), Guild::new(data, &self.user_id));
                if self.expected.remove(&id) && self.expected.is_empty() {
                    return self.set_status(Status::Ready, None);
                }
            }
            "GUILD_UPDATE" => {
                let Some(guild) = self.guilds.get_mut(data["id"].as_str().unwrap_or_default()) else { return };
                guild.name = string(&data["name"]);
                guild.owner_id = string(&data["owner_id"]);
            }
            // `unavailable` : panne passagère chez Discord, le bot y est toujours.
            "GUILD_DELETE" if data["unavailable"] != true => {
                self.guilds.remove(data["id"].as_str().unwrap_or_default());
            }
            "GUILD_MEMBER_UPDATE" if data["user"]["id"] == self.user_id.as_str() => {
                let Some(guild) = self.guilds.get_mut(guild_id) else { return };
                guild.own_roles = list(&data["roles"]).iter().map(string).collect();
            }
            "CHANNEL_CREATE" | "CHANNEL_UPDATE" => {
                let Some(guild) = self.guilds.get_mut(guild_id) else { return };
                guild.channels.insert(string(&data["id"]), Channel::new(data));
            }
            "CHANNEL_DELETE" => {
                let Some(guild) = self.guilds.get_mut(guild_id) else { return };
                guild.channels.remove(data["id"].as_str().unwrap_or_default());
            }
            "GUILD_ROLE_CREATE" | "GUILD_ROLE_UPDATE" => {
                let Some(guild) = self.guilds.get_mut(guild_id) else { return };
                guild.roles.insert(string(&data["role"]["id"]), Role::new(&data["role"]));
            }
            "GUILD_ROLE_DELETE" => {
                let Some(guild) = self.guilds.get_mut(guild_id) else { return };
                guild.roles.remove(data["role_id"].as_str().unwrap_or_default());
            }
            _ => return,
        }
        self.publish();
    }

    async fn message(&mut self, data: &Value) {
        let real = data["type"].as_u64().is_some_and(|kind| REAL_MESSAGES.contains(&kind));
        if !real || data["author"]["id"].is_null() {
            return;
        }
        if data["guild_id"].is_null() {
            if let Some(message) = self.private_message(data).await {
                self.show(&message);
            }
        } else {
            self.show(data);
        }
    }

    fn show(&self, message: &Value) {
        let found = media::extract(message, &self.readable(message));
        if !found.is_empty() {
            let _ = self.events.send(Event::Media { channel_id: string(&message["channel_id"]), found });
        }
    }

    /// Message privé, présenté comme s'il venait du salon écouté. Rien si son auteur
    /// ne voit pas ce salon : n'importe qui sur un serveur du bot peut lui écrire.
    async fn private_message(&mut self, data: &Value) -> Option<Value> {
        let author = data["author"]["id"].as_str()?;
        // Ce que le bot écrit lui-même à quelqu'un ne regarde personne d'autre.
        if author == self.user_id {
            return None;
        }
        let channel_id = self.listening.borrow().clone()?;
        let guild_id = self.guilds.iter().find(|(_, g)| g.channels.contains_key(&channel_id))?.0.clone();
        let member = self.member(&guild_id, author).await?;
        let roles: Vec<String> = list(&member["roles"]).iter().map(string).collect();
        let guild = self.guilds.get(&guild_id)?;
        if !guild.can_view(&guild_id, author, &roles, guild.channels.get(&channel_id)?) {
            return None;
        }
        let mut message = data.clone();
        message["guild_id"] = json!(guild_id);
        message["channel_id"] = json!(channel_id);
        message["member"] = member;
        Some(message)
    }

    async fn member(&mut self, guild_id: &str, user_id: &str) -> Option<Value> {
        self.members.retain(|_, (at, _)| at.elapsed() < MEMBER_MEMORY);
        let key = (guild_id.to_owned(), user_id.to_owned());
        if let Some((_, member)) = self.members.get(&key) {
            return member.clone();
        }
        let client = reqwest::Client::builder().timeout(MEMBER_TIMEOUT).build().ok()?;
        let request = client
            .get(format!("{}/v10/guilds/{guild_id}/members/{user_id}", self.api))
            .header("authorization", format!("Bot {}", self.token))
            .header("user-agent", USER_AGENT);
        let response = request.send().await.ok()?;
        let member = match response.status().as_u16() {
            200 => Some(response.json().await.ok()?),
            404 => None,
            status => {
                eprintln!("Message privé ignoré : Discord répond {status}");
                return None;
            }
        };
        self.members.insert(key, (Instant::now(), member.clone()));
        member
    }

    /// Contenu d'un message, avec des noms à la place des mentions.
    fn readable(&self, data: &Value) -> String {
        static MENTION: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"<(@!?|@&|#)(\d{5,25})>").expect("expression valide"));
        let guild = self.guilds.get(data["guild_id"].as_str().unwrap_or_default());
        MENTION
            .replace_all(data["content"].as_str().unwrap_or_default(), |found: &regex::Captures| {
                let id = &found[2];
                let name = match &found[1] {
                    "#" => guild.and_then(|g| g.channels.get(id)).map(|c| format!("#{}", c.name)),
                    "@&" => guild.and_then(|g| g.roles.get(id)).map(|r| format!("@{}", r.name)),
                    _ => list(&data["mentions"]).iter().find(|user| user["id"] == id).and_then(|user| {
                        let names = [&user["member"]["nick"], &user["global_name"], &user["username"]];
                        names.iter().find_map(|n| n.as_str()).map(|name| format!("@{name}"))
                    }),
                };
                name.unwrap_or_else(|| found[0].to_owned())
            })
            .into_owned()
    }
}

/// L'identifiant d'un message contient sa date.
fn is_recent(message: &Value) -> bool {
    let sent = (bits(&message["id"]) >> 22) + DISCORD_EPOCH_MS;
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
    now.saturating_sub(Duration::from_millis(sent)) < EMBED_WINDOW
}

#[cfg(test)]
mod tests {
    use super::*;

    const GUILD: &str = "200000000000000001";
    const BOT: &str = "100000000000000001";

    fn guild(bot_roles: Value) -> Guild {
        let channel = |id: &str, name: &str, position: i64, kind: u64, overwrites: Value| {
            json!({ "id": id, "name": name, "position": position, "type": kind, "permission_overwrites": overwrites })
        };
        let hidden = json!([{ "id": GUILD, "allow": "0", "deny": "1024" }]);
        let opened = json!([{ "id": GUILD, "allow": "0", "deny": "1024" }, { "id": "7", "allow": "1024", "deny": "0" }]);
        Guild::new(
            &json!({
                "name": "La bande", "owner_id": "1",
                "roles": [
                    { "id": GUILD, "name": "@everyone", "permissions": "1024" }, { "id": "7", "name": "vip", "permissions": "0" },
                    { "id": "8", "name": "admin", "permissions": "8" },
                ],
                "channels": [
                    channel("1", "second", 1, 0, json!([])), channel("2", "premier", 0, 0, json!([])),
                    channel("3", "caché", 2, 0, hidden), channel("4", "vip", 3, 0, opened), channel("5", "catégorie", 0, 4, json!([])),
                ],
                "members": [{ "user": { "id": BOT }, "roles": bot_roles }],
            }),
            BOT,
        )
    }

    fn visible(bot_roles: Value) -> Vec<String> {
        guild(bot_roles).describe(GUILD, BOT).channels.into_iter().map(|c| c.name).collect()
    }

    #[test]
    fn ne_montre_que_les_salons_lisibles_dans_l_ordre() {
        assert_eq!(visible(json!([])), ["premier", "second"]);
        assert_eq!(visible(json!(["7"])), ["premier", "second", "vip"]);
        assert_eq!(visible(json!(["8"])), ["premier", "second", "caché", "vip"]);
    }

    #[test]
    fn seuls_ceux_qui_voient_le_salon_ecrivent_en_prive() {
        let guild = guild(json!(["8"]));
        let can = |user: &str, roles: &[&str], channel: &str| {
            let roles: Vec<String> = roles.iter().map(|r| r.to_string()).collect();
            guild.can_view(GUILD, user, &roles, &guild.channels[channel])
        };
        assert!(can("50", &[], "1"));
        assert!(!can("50", &[], "4"));
        assert!(can("50", &["7"], "4"));
        assert!(can("1", &[], "3"), "propriétaire");
    }

    #[test]
    fn ignore_les_vieux_messages_modifies() {
        assert!(!is_recent(&json!({ "id": "300000000000000001" })));
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as u64;
        assert!(is_recent(&json!({ "id": ((now - DISCORD_EPOCH_MS) << 22).to_string() })));
    }
}
