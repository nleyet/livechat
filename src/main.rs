#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod core;
mod crowd;
mod discord;
mod links;
mod media;
mod overlay;
mod placement;
mod queue;
mod secret;
mod settings_window;
mod system;
#[cfg(feature = "test-port")]
mod test_port;
mod tray;
mod updater;

use std::{path::PathBuf, time::Duration};

use serde_json::Value;
use tauri::{Manager, RunEvent, State, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio::sync::{mpsc, oneshot};

use crate::core::{Core, Message, Options, SKIP_SHORTCUT, Sender};

/// Donne `window.livechat` aux pages.
pub const BRIDGE: &str = include_str!("../ui/bridge.js");

const QUIT_TIMEOUT: Duration = Duration::from_secs(2);

/// Appel d'une page vers l'appli.
#[tauri::command]
async fn action(name: String, argument: Value, sender: State<'_, Sender>) -> Result<Value, ()> {
    let (reply, answer) = oneshot::channel();
    sender.send(Message::Action { name, argument, reply }).map_err(|_| ())?;
    answer.await.map_err(|_| ())
}

/// Même dossier que la version 1.x, pour garder les réglages.
fn data_folder(app: &tauri::App) -> PathBuf {
    #[cfg(feature = "test-port")]
    if let Some(folder) = std::env::var_os("LIVECHAT_USER_DATA") {
        return folder.into();
    }
    app.path().config_dir().unwrap_or_else(|_| ".".into()).join("LiveChat")
}

fn options() -> Options {
    let hidden = std::env::args().any(|a| a == "--hidden" || a == "--updated");
    // Sert aux tests de mise à jour de la version empaquetée.
    let feed = std::env::var("LIVECHAT_FEED").ok();
    #[cfg(feature = "test-port")]
    {
        let var = |name| std::env::var(name).ok();
        Options {
            hidden,
            discord_api: var("LIVECHAT_TEST_API"),
            hosts: match (var("LIVECHAT_TEST_LINKS"), var("LIVECHAT_TEST_NO_FILE")) {
                (Some(base), _) => links::Hosts::local(&base),
                // Oblige TikTok à passer par son lecteur officiel.
                (None, Some(_)) => links::Hosts { tiktok_file: "https://absent.invalid".into(), ..Default::default() },
                _ => links::Hosts::default(),
            },
            feed,
        }
    }
    #[cfg(not(feature = "test-port"))]
    Options { hidden, feed, ..Options::default() }
}

fn main() {
    // Wayland ne laisse pas une appli choisir sa place ni rester devant : on passe
    // par la compatibilité X11, présente sur presque tous les bureaux.
    #[cfg(target_os = "linux")]
    if std::env::var_os("GDK_BACKEND").is_none() {
        unsafe { std::env::set_var("GDK_BACKEND", "x11") };
    }

    let (sender, messages) = mpsc::unbounded_channel::<Message>();
    let shortcut = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _, event| {
            if event.state() == ShortcutState::Pressed {
                core::send(app, Message::Skip);
            }
        })
        .build();

    let mut builder = tauri::Builder::default();
    // Les tests ouvrent deux applis à la fois.
    if cfg!(not(feature = "test-port")) || std::env::var_os("LIVECHAT_TEST_PORT").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| core::send(app, Message::OpenSettings)));
    }
    builder
        .plugin(shortcut)
        .manage(sender.clone())
        .invoke_handler(tauri::generate_handler![action])
        .setup(move |app| {
            let config = config::Config::load(data_folder(app).join("config.json"));
            tray::create(app.handle())?;
            if let Err(error) = app.global_shortcut().register(SKIP_SHORTCUT) {
                eprintln!("Raccourci : {error}"); // déjà pris par une autre appli
            }
            #[cfg(feature = "test-port")]
            test_port::start(app.handle().clone());
            Core::start(app.handle().clone(), config, options(), sender, messages);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("LiveChat ne peut pas démarrer")
        .run(|app, event| match event {
            // Fermer les réglages laisse l'appli tourner en fond.
            RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            RunEvent::WindowEvent { event: WindowEvent::ScaleFactorChanged { .. }, .. } => {
                core::send(app, Message::DisplaysChanged);
            }
            RunEvent::Exit => {
                let (done, finished) = oneshot::channel();
                core::send(app, Message::Quit(done));
                // Quitter ne doit pas se faire attendre si Discord ne répond pas.
                let _ = tauri::async_runtime::block_on(async { tokio::time::timeout(QUIT_TIMEOUT, finished).await });
            }
            _ => {}
        });
}
