//! Fenêtre des médias, par-dessus le reste.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{
    AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    utils::config::BackgroundThrottlingPolicy, window::Color,
};
use tokio::time::{Duration, Instant};

use crate::{
    config::Settings,
    placement::{Rect, overlay_bounds},
    system,
};

pub const LABEL: &str = "overlay";
/// Un même appui peut être vu deux fois, par la page et par `watch_cursor`.
const SKIP_PAUSE: Duration = Duration::from_millis(300);

/// Place de la carte et du bouton « Passer » dans la page, en pixels CSS.
#[derive(Clone, Copy, Deserialize)]
struct Card {
    card: Area,
    button: Area,
}

#[derive(Clone, Copy, Deserialize)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Area {
    fn contains(&self, x: f64, y: f64) -> bool {
        Rect { x: self.x, y: self.y, width: self.width, height: self.height }.contains(x, y)
    }
}

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
struct Hover {
    card: bool,
    button: bool,
}

#[derive(Serialize)]
pub struct Display {
    id: String,
    name: String,
    width: u32,
    height: u32,
}

pub struct Overlay {
    app: AppHandle,
    ready: bool,
    card: Option<Card>,
    hover: Hover,
    /// Le bouton de la souris était enfoncé au dernier relevé.
    pressed: bool,
    skipped_at: Option<Instant>,
    watched: Option<u64>,
}

impl Overlay {
    pub fn new(app: AppHandle) -> Self {
        Self { app, ready: false, card: None, hover: Hover::default(), pressed: false, skipped_at: None, watched: None }
    }

    fn window(&self) -> Option<WebviewWindow> {
        self.app.get_webview_window(LABEL)
    }

    pub fn is_ready(&self) -> bool {
        self.ready
    }

    pub fn set_ready(&mut self) {
        self.ready = true;
    }

    /// Crée la fenêtre si besoin. Sa page prévient quand elle est prête.
    pub fn open(&mut self, settings: &Settings) {
        if self.window().is_some() {
            return;
        }
        self.ready = false;
        let built = WebviewWindowBuilder::new(&self.app, LABEL, WebviewUrl::App("overlay.html".into()))
            .title("LiveChat")
            .visible(false)
            .decorations(false)
            .transparent(true)
            .background_color(Color(0, 0, 0, 0))
            .shadow(false)
            // GTK ignore les changements de taille d'une fenêtre fixe.
            .resizable(cfg!(not(windows)))
            .focused(false)
            .focusable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .background_throttling(BackgroundThrottlingPolicy::Disabled)
            .additional_browser_args(&system::browser_args())
            .initialization_script(crate::BRIDGE)
            .initialization_script_for_all_frames(include_str!("../ui/player.js"))
            .build();
        match built {
            Ok(window) => {
                system::identify_to_players(&window);
                self.place(&window, settings);
            }
            Err(error) => eprintln!("Fenêtre des médias : {error}"),
        }
    }

    pub fn close(&mut self) {
        self.ready = false;
        self.card = None;
        self.hover = Hover::default();
        if let Some(window) = self.window() {
            let _ = window.destroy();
        }
    }

    /// Envoie un message à la page, si elle est prête à l'entendre.
    pub fn send(&self, channel: &str, value: &Value) {
        if self.ready {
            if let Some(window) = self.window() {
                let _ = window.eval(format!("livechat.receive({channel:?}, {value})"));
            }
        }
    }

    pub fn raise(&mut self, settings: &Settings) {
        let Some(window) = self.window() else { return };
        self.place(&window, settings);
        system::show_on_top(&window);
        // Les clics traversent la fenêtre : elle ne gêne ni un jeu ni le bureau.
        // Sous Linux, cela ne se règle qu'une fois la fenêtre montrée.
        system::set_click_through(&window, !self.hover.button);
    }

    pub fn hide(&mut self) {
        self.card = None;
        self.set_hover(Hover::default());
        if let Some(window) = self.window() {
            system::hide(&window);
        }
    }

    fn place(&self, window: &WebviewWindow, settings: &Settings) {
        let Some(monitor) = self.monitor(settings) else { return };
        let area = monitor.work_area();
        let area = Rect {
            x: area.position.x.into(),
            y: area.position.y.into(),
            width: area.size.width.into(),
            height: area.size.height.into(),
        };
        let bounds = overlay_bounds(area, settings.corner, settings.size, settings.margin * monitor.scale_factor());
        let _ = window.set_position(PhysicalPosition::new(bounds.x.round() as i32, bounds.y.round() as i32));
        // Après la position : changer d'écran peut changer l'échelle, donc la taille.
        let _ = window.set_size(PhysicalSize::new(bounds.width.round() as u32, bounds.height.round() as u32));
    }

    /* ---------- Écrans ---------- */

    fn monitor(&self, settings: &Settings) -> Option<Monitor> {
        let monitors = self.app.available_monitors().unwrap_or_default();
        let chosen = monitors.iter().find(|m| m.name().is_some() && m.name() == settings.display.as_ref());
        chosen.cloned().or_else(|| self.app.primary_monitor().ok().flatten()).or_else(|| monitors.first().cloned())
    }

    /// Identifiant de l'écran utilisé.
    pub fn display(&self, settings: &Settings) -> Option<String> {
        self.monitor(settings).and_then(|m| m.name().cloned())
    }

    pub fn displays(&self) -> Vec<Display> {
        let primary = self.app.primary_monitor().ok().flatten();
        let primary = primary.as_ref().and_then(|m| m.name());
        let monitors = self.app.available_monitors().unwrap_or_default();
        let describe = |(i, m): (usize, &Monitor)| Display {
            id: m.name().cloned().unwrap_or_default(),
            name: format!("Écran {}{}", i + 1, if m.name() == primary { " (principal)" } else { "" }),
            width: m.size().width,
            height: m.size().height,
        };
        monitors.iter().enumerate().map(describe).collect()
    }

    /* ---------- Bouton « Passer » ---------- */

    pub fn set_card(&mut self, card: &Value) {
        self.card = Card::deserialize(card).ok();
    }

    /// Relève la souris pendant la lecture ; renvoie `true` si quelqu'un vient de
    /// cliquer sur « Passer ». La fenêtre laisse passer les clics et ne voit donc
    /// pas la souris. On la relève nous-mêmes, clic compris, car sur certains PC
    /// une fenêtre redevenue cliquable ne reçoit plus les clics. Écouter toute la
    /// souris en continu pourrait ralentir un jeu.
    pub fn watch_cursor(&mut self, current: Option<u64>) -> bool {
        let Some(window) = self.window().filter(|_| self.ready) else { return false };
        if self.watched != current {
            self.watched = current;
            self.skipped_at = Some(Instant::now());
        }
        let hover = self.hover_at(&window).unwrap_or_default();
        self.set_hover(hover);

        let pressed = system::is_mouse_pressed();
        let clicked = pressed && !self.pressed && hover.button;
        self.pressed = pressed;
        if !clicked || self.skipped_at.is_some_and(|at| at.elapsed() < SKIP_PAUSE) {
            return false;
        }
        true
    }

    fn hover_at(&self, window: &WebviewWindow) -> Option<Hover> {
        let card = self.card?;
        let cursor = system::cursor_position(&self.app)?;
        let origin = window.outer_position().ok()?;
        let scale = window.scale_factor().ok()?;
        let x = (cursor.x - f64::from(origin.x)) / scale;
        let y = (cursor.y - f64::from(origin.y)) / scale;
        Some(Hover { card: card.card.contains(x, y), button: card.button.contains(x, y) })
    }

    fn set_hover(&mut self, hover: Hover) {
        if hover == self.hover {
            return;
        }
        if hover.button != self.hover.button {
            if let Some(window) = self.window() {
                // Prend le clic, pour qu'il n'aille pas aussi à ce qu'il y a dessous.
                system::set_click_through(&window, !hover.button);
            }
        }
        self.hover = hover;
        self.send("hover", &serde_json::json!(hover));
    }
}
