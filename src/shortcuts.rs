//! Raccourcis clavier, qui marchent aussi depuis un jeu.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

use crate::config::Settings;

const INVALID: &str = "Cette touche ne peut pas servir de raccourci.";
const TOO_SHORT: &str = "Ajoute Ctrl ou Alt : seule, cette touche ne marcherait plus ailleurs.";
const CONSOLE: &str = "Sous Linux, ces touches changent de console. Prends-en d'autres.";
const DUPLICATE: &str = "Ce raccourci sert déjà à autre chose dans LiveChat.";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Command {
    Skip,
    Pause,
}

impl Command {
    const ALL: [Self; 2] = [Self::Skip, Self::Pause];

    /// Nom du réglage qui garde les touches.
    pub fn setting(self) -> &'static str {
        match self {
            Self::Skip => "skipShortcut",
            Self::Pause => "pauseShortcut",
        }
    }

    fn keys(self, settings: &Settings) -> &str {
        match self {
            Self::Skip => &settings.skip_shortcut,
            Self::Pause => &settings.pause_shortcut,
        }
    }
}

pub struct Shortcuts {
    app: AppHandle,
    active: Vec<(Command, Shortcut)>,
}

impl Shortcuts {
    pub fn new(app: AppHandle) -> Self {
        Self { app, active: Vec::new() }
    }

    /// Demande au système les raccourcis choisis, à la place des précédents.
    pub fn apply(&mut self, settings: &Settings) {
        self.suspend();
        for command in Command::ALL {
            let Ok(shortcut) = command.keys(settings).parse::<Shortcut>() else { continue };
            match self.app.global_shortcut().register(shortcut) {
                Ok(()) => self.active.push((command, shortcut)),
                Err(error) => eprintln!("Raccourci : {error}"), // déjà pris par une autre appli
            }
        }
    }

    /// Rend les touches, par exemple pendant qu'on en choisit de nouvelles.
    pub fn suspend(&mut self) {
        for (_, shortcut) in self.active.drain(..) {
            if let Err(error) = self.app.global_shortcut().unregister(shortcut) {
                eprintln!("Raccourci : {error}");
            }
        }
    }

    pub fn is_active(&self, command: Command) -> bool {
        self.active.iter().any(|(c, _)| *c == command)
    }

    pub fn command(&self, pressed: &Shortcut) -> Option<Command> {
        self.active.iter().find(|(_, shortcut)| shortcut == pressed).map(|(command, _)| *command)
    }

    pub fn describe(&self, settings: &Settings) -> Value {
        let one = |command: Command| json!({ "keys": command.keys(settings), "active": self.is_active(command) });
        json!({ "skip": one(Command::Skip), "pause": one(Command::Pause) })
    }
}

/// Vérifie des touches choisies pour `command`. Vide : pas de raccourci.
pub fn check(command: Command, keys: &str, settings: &Settings) -> Result<(), &'static str> {
    if keys.is_empty() {
        return Ok(());
    }
    let shortcut: Shortcut = keys.parse().map_err(|_| INVALID)?;
    if !shortcut.mods.intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER) && !is_spare(shortcut.key) {
        return Err(TOO_SHORT);
    }
    let console = shortcut.mods.contains(Modifiers::CONTROL | Modifiers::ALT) && is_function(shortcut.key);
    if cfg!(target_os = "linux") && console {
        return Err(CONSOLE);
    }
    let taken = Command::ALL.iter().any(|c| *c != command && c.keys(settings).parse::<Shortcut>().is_ok_and(|other| other == shortcut));
    if taken { Err(DUPLICATE) } else { Ok(()) }
}

fn is_function(key: Code) -> bool {
    key.to_string().strip_prefix('F').is_some_and(|number| number.parse::<u8>().is_ok())
}

/// Touches qui n'écrivent rien : on peut les prendre seules.
fn is_spare(key: Code) -> bool {
    is_function(key) || matches!(key, Code::Pause | Code::ScrollLock)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuse_les_touches_qui_generaient() {
        let settings = Settings::default();
        let skip = |keys| check(Command::Skip, keys, &settings);
        assert_eq!(skip(""), Ok(()));
        for good in ["Ctrl+Alt+KeyK", "F8", "Shift+F8", "Pause", "Super+Digit1", "Ctrl+Numpad0", "Ctrl+Shift+F10"] {
            assert_eq!(skip(good), Ok(()), "{good}");
        }
        for bare in ["KeyK", "Shift+KeyK", "Space", "Digit1"] {
            assert_eq!(skip(bare), Err(TOO_SHORT), "{bare}");
        }
        assert_eq!(skip("Ctrl+Alt"), Err(INVALID));
        assert_eq!(skip("Ctrl+Nimporte"), Err(INVALID));
        assert_eq!(skip("Ctrl+Alt+F8"), if cfg!(target_os = "linux") { Err(CONSOLE) } else { Ok(()) });
        assert_eq!(skip(&settings.pause_shortcut), Err(DUPLICATE));
        assert_eq!(check(Command::Pause, &settings.pause_shortcut, &settings), Ok(()));
    }
}
