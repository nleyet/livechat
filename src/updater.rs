//! Mises à jour : cherche, télécharge, vérifie et installe les versions publiées
//! sur GitHub.
//!
//! Le fichier `latest.yml` garde le format d'electron-updater, pour que les
//! versions 1.x sachent passer à la 2.0.

use std::{io::Write, path::PathBuf, process::Command, sync::LazyLock, time::Duration};

use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::StreamExt;
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha512};
use tauri::AppHandle;

use crate::core::{Message, Sender};

pub const CHECK_EVERY: Duration = Duration::from_secs(4 * 3600);
const FEED: &str = "https://github.com/nleyet/livechat/releases/latest/download";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const FILE: &str = if cfg!(windows) { "latest.yml" } else { "latest-linux.yml" };

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Clone, Debug, PartialEq)]
enum Status {
    /// Cette copie ne sait pas se mettre à jour (lancée depuis les sources…).
    None,
    Checking,
    Current,
    Downloading { version: String, percent: u64 },
    Ready { version: String, file: PathBuf },
    Error,
}

#[derive(Debug)]
pub struct Event(Status);

pub struct Updater {
    feed: String,
    sender: Sender,
    status: Status,
    /// Demandée avec le bouton : on installe dès que c'est téléchargé.
    manual: bool,
}

impl Updater {
    pub fn new(feed: Option<String>, sender: Sender) -> Self {
        Self { feed: feed.unwrap_or_else(|| FEED.into()), sender, status: Status::None, manual: false }
    }

    pub fn check(&mut self) {
        let busy = matches!(self.status, Status::Checking | Status::Downloading { .. } | Status::Ready { .. });
        if busy || !can_update() {
            return;
        }
        self.status = Status::Checking;
        let (feed, sender) = (self.feed.clone(), self.sender.clone());
        tauri::async_runtime::spawn(async move {
            let status = fetch(&feed, &sender).await.unwrap_or_else(|error| {
                eprintln!("Mise à jour : {error}");
                Status::Error
            });
            let _ = sender.send(Message::Update(Event(status)));
        });
    }

    /// Bouton des réglages. Renvoie `true` si l'installation peut commencer.
    pub fn update_now(&mut self) -> bool {
        self.manual = true;
        self.check();
        matches!(self.status, Status::Ready { .. })
    }

    /// Renvoie `true` si une installation demandée avec le bouton est prête.
    pub fn apply(&mut self, Event(status): Event) -> bool {
        self.status = status;
        match self.status {
            Status::Ready { .. } => std::mem::take(&mut self.manual),
            Status::Current | Status::Error => {
                self.manual = false;
                false
            }
            _ => false,
        }
    }

    pub fn ready_version(&self) -> Option<String> {
        match &self.status {
            Status::Ready { version, .. } => Some(version.clone()),
            _ => None,
        }
    }

    pub fn describe(&self) -> Value {
        let (update, next, percent) = match &self.status {
            Status::None => ("none", None, 0),
            Status::Checking => ("checking", None, 0),
            Status::Current => ("current", None, 0),
            Status::Downloading { version, percent } => ("downloading", Some(version), *percent),
            Status::Ready { version, .. } => ("ready", Some(version), 100),
            Status::Error => ("error", None, 0),
        };
        json!({ "version": VERSION, "update": update, "next": next, "percent": percent })
    }

    /// Lance l'installation et quitte ; la nouvelle version démarre toute seule.
    pub fn install(&mut self, app: &AppHandle) {
        let Status::Ready { file, .. } = &self.status else { return };
        match run_installer(file) {
            Ok(()) => app.exit(0),
            Err(error) => {
                eprintln!("Installation : {error}");
                self.status = Status::Error;
            }
        }
    }
}

#[cfg(windows)]
fn can_update() -> bool {
    // L'installeur pose son désinstalleur à côté du programme.
    std::env::current_exe().is_ok_and(|exe| exe.with_file_name("uninstall.exe").exists())
}

#[cfg(not(windows))]
fn can_update() -> bool {
    // Seule l'AppImage est un fichier à nous ; un paquet .deb se met à jour à la main.
    std::env::var_os("APPIMAGE").is_some()
}

#[cfg(windows)]
fn run_installer(file: &std::path::Path) -> Result<()> {
    Command::new(file).args(["/S", "/UPDATE", "/R", "/ARGS", "--hidden"]).spawn()?;
    Ok(())
}

#[cfg(not(windows))]
fn run_installer(file: &std::path::Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let target = PathBuf::from(std::env::var_os("APPIMAGE").ok_or("AppImage introuvable")?);
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755))?;
    // Copie à côté puis renomme : une coupure ne laisse jamais un fichier à moitié écrit.
    let next = target.with_extension("nouveau");
    std::fs::copy(file, &next)?;
    std::fs::rename(&next, &target)?;
    // Attend que cette copie ait quitté, sinon la nouvelle se croirait en double.
    Command::new("sh").args(["-c", "sleep 2; exec \"$0\" --hidden"]).arg(target).spawn()?;
    Ok(())
}

struct Release {
    version: String,
    path: String,
    sha512: String,
}

fn parse_feed(text: &str) -> Option<Release> {
    static LINE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?m)^(version|path|sha512): *['"]?([^'"\r\n]+)"#).expect("expression valide"));
    let find = |key: &str| LINE.captures_iter(text).find(|c| &c[1] == key).map(|c| c[2].trim().to_owned());
    let release = Release { version: find("version")?, path: find("path")?, sha512: find("sha512")? };
    // Un simple nom de fichier, à prendre à côté du flux.
    (!release.path.contains(['/', '\\'])).then_some(release)
}

fn is_newer(version: &str, than: &str) -> bool {
    let parts = |v: &str| v.split('.').map(|p| p.parse::<u64>().ok()).collect::<Option<Vec<_>>>();
    matches!((parts(version), parts(than)), (Some(new), Some(old)) if new > old)
}

async fn fetch(feed: &str, sender: &Sender) -> Result<Status> {
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).user_agent("LiveChat").build()?;
    let text = client.get(format!("{feed}/{FILE}")).send().await?.error_for_status()?.text().await?;
    let Release { version, path, sha512 } = parse_feed(&text).ok_or("flux de mise à jour illisible")?;
    if !is_newer(&version, VERSION) {
        return Ok(Status::Current);
    }

    let response = client.get(format!("{feed}/{path}")).send().await?.error_for_status()?;
    let total = response.content_length().unwrap_or(0).max(1);
    let folder = std::env::temp_dir().join("livechat-maj");
    std::fs::create_dir_all(&folder)?;
    let target = folder.join(&path);
    let mut file = std::fs::File::create(&target)?;
    let mut hash = Sha512::new();
    let mut stream = response.bytes_stream();
    let (mut received, mut shown) = (0, None);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        file.write_all(&chunk)?;
        hash.update(&chunk);
        received += chunk.len() as u64;
        let percent = (received * 100 / total).min(100);
        if shown != Some(percent) {
            shown = Some(percent);
            let _ = sender.send(Message::Update(Event(Status::Downloading { version: version.clone(), percent })));
        }
    }
    drop(file);
    if STANDARD.encode(hash.finalize()) != sha512 {
        let _ = std::fs::remove_file(&target);
        return Err("le fichier téléchargé est abîmé".into());
    }
    Ok(Status::Ready { version, file: target })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compare_les_versions() {
        assert!(is_newer("2.0.10", "2.0.9"));
        assert!(is_newer("10.0.0", "9.9.9"));
        assert!(!is_newer("2.0.0", "2.0.0"));
        assert!(!is_newer("1.9.9", "2.0.0"));
        assert!(!is_newer("n'importe quoi", "2.0.0"));
    }

    #[test]
    fn lit_le_flux_d_electron_updater() {
        let text = "version: 1.5.0\nfiles:\n  - url: LiveChat-Setup-1.5.0.exe\n    sha512: faux\n    size: 1\npath: LiveChat-Setup-1.5.0.exe\nsha512: vrai==\nreleaseDate: '2026-12-25T23:32:00.000Z'\n";
        let release = parse_feed(text).unwrap();
        assert_eq!((release.version.as_str(), release.path.as_str(), release.sha512.as_str()), ("1.5.0", "LiveChat-Setup-1.5.0.exe", "vrai=="));
        assert!(parse_feed("version: 3.0.0\npath: ../../pirate.exe\nsha512: x").is_none());
    }
}
