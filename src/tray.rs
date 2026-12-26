//! Icône près de l'horloge.

use tauri::{
    AppHandle, Manager,
    image::Image,
    menu::{CheckMenuItem, MenuBuilder, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
};

use crate::{
    core::{self, Message},
    discord::Status,
};

struct Tray {
    icon: TrayIcon,
    skip: MenuItem<tauri::Wry>,
    pause: CheckMenuItem<tauri::Wry>,
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let settings = MenuItem::with_id(app, "settings", "Réglages", true, None::<&str>)?;
    let skip = MenuItem::with_id(app, "skip", "Passer ce média", false, None::<&str>)?;
    let pause = CheckMenuItem::with_id(app, "pause", "Pause", true, false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>)?;
    let menu = MenuBuilder::new(app)
        .items(&[&settings, &skip, &pause, &PredefinedMenuItem::separator(app)?, &quit])
        .build()?;
    let icon = TrayIconBuilder::with_id("livechat")
        .icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "settings" => core::send(app, Message::OpenSettings),
            "skip" => core::send(app, Message::Skip),
            "pause" => core::send(app, Message::TogglePause),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|icon, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                core::send(icon.app_handle(), Message::OpenSettings);
            }
        })
        .build(app)?;
    app.manage(Tray { icon, skip, pause });
    Ok(())
}

pub fn refresh(app: &AppHandle, paused: bool, playing: bool, status: Status) {
    let Some(tray) = app.try_state::<Tray>() else { return };
    let label = match status {
        _ if paused => "en pause",
        Status::Off => "non connecté",
        Status::Connecting => "connexion…",
        Status::Ready => "connecté",
        Status::Error => "problème de connexion",
    };
    let _ = tray.icon.set_tooltip(Some(format!("LiveChat : {label}")));
    let _ = tray.skip.set_enabled(playing);
    let _ = tray.pause.set_checked(paused);
}
