//! Fenêtre de réglages. Elle n'existe que tant qu'elle est ouverte.

use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent, utils::config::Color};

use crate::core::{Message, Sender};

pub const LABEL: &str = "settings";

pub fn is_open(app: &AppHandle) -> bool {
    app.get_webview_window(LABEL).is_some()
}

pub fn open(app: &AppHandle, sender: &Sender) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("settings.html".into()))
        .title("LiveChat")
        .inner_size(860.0, 680.0)
        .min_inner_size(720.0, 560.0)
        .center()
        .background_color(Color(0x1c, 0x20, 0x30, 0xff))
        .additional_browser_args(&crate::system::browser_args())
        .initialization_script(crate::BRIDGE)
        .build();
    match built {
        Ok(window) => {
            let _ = window.set_focus();
            let sender = sender.clone();
            window.on_window_event(move |event| {
                if matches!(event, WindowEvent::Destroyed) {
                    let _ = sender.send(Message::SettingsClosed);
                }
            });
        }
        Err(error) => eprintln!("Fenêtre de réglages : {error}"),
    }
}

pub fn send(app: &AppHandle, state: &Value) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.eval(format!("window.livechat?.receive('state', {state})"));
    }
}
