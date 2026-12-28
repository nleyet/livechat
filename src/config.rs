//! Réglages, gardés dans un fichier JSON, et codes d'invitation.

use std::{fs, path::PathBuf};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};

use crate::secret;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

impl Corner {
    pub fn is_left(self) -> bool {
        matches!(self, Corner::TopLeft | Corner::BottomLeft)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Arrivé avec un code d'invitation : le salon et les invitations sont gérés
    /// par la personne qui a entré la clé du bot.
    pub guest: bool,
    pub guild_id: Option<String>,
    pub channel_id: Option<String>,
    pub display: Option<String>,
    pub corner: Corner,
    pub size: f64,
    pub margin: f64,
    pub volume: f64,
    pub image_seconds: f64,
    pub max_video_seconds: f64,
    pub show_caption: bool,
    pub show_text: bool,
    pub autostart: bool,
    pub paused: bool,
    /// Vide : pas de raccourci.
    pub skip_shortcut: String,
    pub pause_shortcut: String,
    pub tried_update: Option<String>,
    pub reopen_settings: bool,
    /// Tiré au hasard, pour compter les applis ouvertes. Rien de personnel.
    pub instance: Option<String>,
}

/// Sous Linux, Ctrl + Alt + F1 à F12 quitte le bureau pour une console.
pub const SHORTCUT_MODIFIERS: &str = if cfg!(target_os = "linux") { "Ctrl+Shift" } else { "Ctrl+Alt" };

impl Default for Settings {
    fn default() -> Self {
        Self {
            guest: false,
            guild_id: None,
            channel_id: None,
            display: None,
            corner: Corner::BottomRight,
            size: 30.0,
            margin: 24.0,
            volume: 50.0,
            image_seconds: 6.0,
            max_video_seconds: 0.0,
            show_caption: true,
            show_text: false,
            autostart: false,
            paused: false,
            skip_shortcut: format!("{SHORTCUT_MODIFIERS}+F10"),
            pause_shortcut: format!("{SHORTCUT_MODIFIERS}+F9"),
            tried_update: None,
            reopen_settings: false,
            instance: None,
        }
    }
}

fn set<T: DeserializeOwned>(target: &mut T, value: &Value, valid: impl Fn(&T) -> bool) {
    if let Ok(parsed) = T::deserialize(value) {
        if valid(&parsed) {
            *target = parsed;
        }
    }
}

fn is_snowflake(id: &str) -> bool {
    (5..=25).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

fn is_shortcut(keys: &str) -> bool {
    keys.is_empty() || keys.parse::<tauri_plugin_global_shortcut::Shortcut>().is_ok()
}

fn is_instance(id: &str) -> bool {
    id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Settings {
    /// Applique seulement les réglages connus et valides.
    pub fn apply(&mut self, patch: &Map<String, Value>) {
        let id = |v: &Option<String>| v.as_deref().is_none_or(is_snowflake);
        let short = |v: &Option<String>| v.as_ref().is_none_or(|s| s.len() < 200);
        for (key, value) in patch {
            match key.as_str() {
                "guest" => set(&mut self.guest, value, |_| true),
                "guildId" => set(&mut self.guild_id, value, id),
                "channelId" => set(&mut self.channel_id, value, id),
                "display" => set(&mut self.display, value, short),
                "corner" => set(&mut self.corner, value, |_| true),
                "size" => set(&mut self.size, value, |v| (10.0..=80.0).contains(v)),
                "margin" => set(&mut self.margin, value, |v| (0.0..=200.0).contains(v)),
                "volume" => set(&mut self.volume, value, |v| (0.0..=100.0).contains(v)),
                "imageSeconds" => set(&mut self.image_seconds, value, |v| (1.0..=60.0).contains(v)),
                "maxVideoSeconds" => set(&mut self.max_video_seconds, value, |v| (0.0..=600.0).contains(v)),
                "showCaption" => set(&mut self.show_caption, value, |_| true),
                "showText" => set(&mut self.show_text, value, |_| true),
                "autostart" => set(&mut self.autostart, value, |_| true),
                "paused" => set(&mut self.paused, value, |_| true),
                "skipShortcut" => set(&mut self.skip_shortcut, value, |v| is_shortcut(v)),
                "pauseShortcut" => set(&mut self.pause_shortcut, value, |v| is_shortcut(v)),
                "triedUpdate" => set(&mut self.tried_update, value, short),
                "reopenSettings" => set(&mut self.reopen_settings, value, |_| true),
                "instance" => set(&mut self.instance, value, |v| v.as_deref().is_none_or(is_instance)),
                _ => {}
            }
        }
    }
}

pub struct Config {
    file: PathBuf,
    pub values: Settings,
    token: Option<String>,
}

impl Config {
    pub fn load(file: PathBuf) -> Self {
        // Premier lancement, ou fichier illisible : on repart des valeurs par défaut.
        let saved: Map<String, Value> =
            fs::read(&file).ok().and_then(|data| serde_json::from_slice(&data).ok()).unwrap_or_default();
        let mut values = Settings::default();
        values.apply(&saved);
        // Clé chiffrée par un autre compte Windows : il faudra la ressaisir.
        let folder = file.parent().expect("le fichier de réglages est dans un dossier");
        let token = saved.get("token").and_then(Value::as_str).and_then(|text| secret::decrypt(text, folder));
        let config = Self { file, values, token };
        config.leave_electron();
        config
    }

    /// Premier lancement après la version 1.x : garde la clé du bot sous son
    /// nouveau chiffrement, puis efface ce qu'Electron laissait à côté.
    fn leave_electron(&self) {
        // L'installeur téléchargé par la 1.x, encore ouvert au tout premier lancement.
        #[cfg(windows)]
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let _ = fs::remove_dir_all(PathBuf::from(local).join("livechat-updater"));
        }
        let folder = self.file.parent().expect("le fichier de réglages est dans un dossier");
        if !folder.join("Local State").exists() {
            return;
        }
        self.save();
        for name in ELECTRON_FILES {
            let path = folder.join(name);
            let _ = if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) };
        }
    }

    pub fn token(&self) -> Option<&str> {
        self.token.as_deref()
    }

    pub fn set_token(&mut self, token: Option<String>) {
        self.token = token.filter(|t| !t.is_empty());
        self.save();
    }

    pub fn update(&mut self, patch: &Value) {
        if let Some(patch) = patch.as_object() {
            self.values.apply(patch);
            self.save();
        }
    }

    fn save(&self) {
        let mut data = json!(self.values);
        if let Some(token) = &self.token {
            data["token"] = json!(secret::encrypt(token));
        }
        if let Err(error) = self.write(&data) {
            eprintln!("Réglages : {error}");
        }
    }

    fn write(&self, data: &Value) -> std::io::Result<()> {
        if let Some(folder) = self.file.parent() {
            fs::create_dir_all(folder)?;
        }
        let temp = self.file.with_extension("json.tmp");
        fs::write(&temp, serde_json::to_vec_pretty(data)?)?;
        secret::restrict(&temp)?;
        fs::rename(temp, &self.file)
    }
}

const ELECTRON_FILES: [&str; 28] = [
    ".updaterId", "blob_storage", "Cache", "Code Cache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache",
    "declarative_performance_observer.db", "declarative_performance_observer.db-journal", "DevToolsActivePort", "DIPS",
    "DIPS-wal", "Extension State", "GPUCache", "GPUPersistentCache", "GrShaderCache", "IndexedDB", "Local State",
    "Local Storage", "lockfile", "Network", "Partitions", "Preferences", "Session Storage", "ShaderCache",
    "Shared Dictionary", "SharedStorage", "WebStorage",
];

const INVITE_PREFIX: &str = "livechat-";

/// Code à donner aux amis : il contient la clé du bot et le salon à écouter.
#[derive(Debug, PartialEq)]
pub struct Invite {
    pub token: String,
    pub guild_id: String,
    pub channel_id: String,
}

impl Invite {
    pub fn encode(&self) -> String {
        let data = json!([self.token, self.guild_id, self.channel_id]).to_string();
        format!("{INVITE_PREFIX}{}", URL_SAFE_NO_PAD.encode(data))
    }

    pub fn decode(code: &str) -> Option<Self> {
        let data = URL_SAFE_NO_PAD.decode(code.trim().strip_prefix(INVITE_PREFIX)?).ok()?;
        let (token, guild_id, channel_id): (String, String, String) = serde_json::from_slice(&data).ok()?;
        (!token.is_empty() && is_snowflake(&guild_id) && is_snowflake(&channel_id))
            .then_some(Self { token, guild_id, channel_id })
    }
}

pub fn looks_like_invite(text: &str) -> bool {
    text.starts_with(INVITE_PREFIX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignore_les_reglages_inconnus_ou_invalides() {
        let mut settings = Settings::default();
        let patch = json!({
            "volume": 500, "size": "grand", "corner": "milieu", "guildId": "abc", "inconnu": 1,
            "margin": 40, "channelId": "300000000000000001", "displayId": 12,
        });
        settings.apply(patch.as_object().unwrap());
        let expected = Settings { margin: 40.0, channel_id: Some("300000000000000001".into()), ..Settings::default() };
        assert_eq!(settings, expected);
        settings.apply(json!({ "channelId": null }).as_object().unwrap());
        assert_eq!(settings.channel_id, None);
    }

    #[test]
    fn garde_les_reglages_et_la_cle() {
        let folder = std::env::temp_dir().join(format!("livechat-test-{}", std::process::id()));
        let file = folder.join("config.json");
        let mut config = Config::load(file.clone());
        config.update(&json!({ "volume": 12 }));
        config.set_token(Some("ma.cle".into()));
        assert!(!fs::read_to_string(&file).unwrap().contains("ma.cle"));
        let again = Config::load(file);
        assert_eq!((again.values.volume, again.token()), (12.0, Some("ma.cle")));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn code_d_invitation() {
        // Fait par la version 1.x : les codes déjà donnés doivent rester valables.
        let old = "livechat-WyJhLmIuYyIsIjIwMDAwMDAwMDAwMDAwMDAwMSIsIjMwMDAwMDAwMDAwMDAwMDAwMSJd";
        let invite = Invite::decode(&format!(" {old} ")).unwrap();
        assert_eq!(invite.token, "a.b.c");
        assert_eq!(invite.encode(), old);
        for bad in ["", "a.b.c", "livechat-", "livechat-abc", &old[..40]] {
            assert_eq!(Invite::decode(bad), None, "{bad}");
        }
    }
}
