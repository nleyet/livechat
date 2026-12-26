//! Compte les applis ouvertes avec le même bot.
//!
//! LiveChat n'a pas de serveur : chaque appli garde une balise chez Discord, et
//! toutes comptent les balises récentes. Une balise est un « emoji d'application »,
//! que personne ne voit dans Discord et qui ne demande aucune autorisation. Son nom
//! contient un identifiant tiré au hasard et l'heure du dernier signe de vie.

use std::{
    collections::HashSet,
    sync::Mutex,
    time::{Duration, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, header};
use serde_json::{Value, json};
use tokio::{
    sync::watch,
    time::{sleep, timeout},
};

const PREFIX: &str = "livechat_";
const EVERY: Duration = Duration::from_secs(90);
const TIMEOUT: Duration = Duration::from_secs(20);
/// Quitter ne doit pas se faire attendre si Discord ne répond pas.
const LEAVE_TIMEOUT: Duration = Duration::from_millis(1500);
/// Balises abandonnées effacées à chaque tour, au plus.
const CLEANED: usize = 3;

/// Balise de cette appli, à effacer en quittant.
static OWN: Mutex<Option<RequestBuilder>> = Mutex::new(None);

pub struct Access {
    pub api: String,
    pub token: String,
    pub application_id: String,
    /// Identifiant de cette installation : relancée après un plantage, l'appli
    /// reprend sa balise au lieu de compter double.
    pub instance: String,
}

struct Beacon {
    emoji: String,
    instance: String,
    seen: u64,
}

impl Beacon {
    fn parse(emoji: &Value) -> Option<Self> {
        let (instance, seen) = emoji["name"].as_str()?.strip_prefix(PREFIX)?.split_once('_')?;
        Some(Self { emoji: emoji["id"].as_str()?.into(), instance: instance.into(), seen: seen.parse().ok()? })
    }
}

fn beacon_name(instance: &str, now: u64) -> String {
    format!("{PREFIX}{instance}_{now}")
}

/// Combien d'applis ont donné signe de vie, celle-ci comprise.
fn count(beacons: &[Beacon], instance: &str, now: u64, alive: u64) -> usize {
    let others = beacons.iter().filter(|b| b.instance != instance && now.saturating_sub(b.seen) <= alive);
    others.map(|b| &b.instance).collect::<HashSet<_>>().len() + 1
}

pub fn describe(people: usize) -> String {
    if people > 1 { format!("{people} personnes sur LiveChat") } else { "1 personne sur LiveChat".into() }
}

pub fn new_instance() -> String {
    format!("{:08x}", rand::random::<u32>())
}

/// Temps entre deux signes de vie ; les tests ne peuvent pas attendre si longtemps.
fn period() -> Duration {
    #[cfg(feature = "test-port")]
    if let Some(ms) = std::env::var("LIVECHAT_TEST_BEAT").ok().and_then(|v| v.parse().ok()) {
        return Duration::from_millis(ms);
    }
    EVERY
}

/// Donne signe de vie et compte les autres, sans fin. Un échec attend le tour
/// suivant et ne gêne ni la connexion ni la lecture.
pub async fn watch(access: Access, people: watch::Sender<Option<usize>>) {
    let Ok(client) = Client::builder().timeout(TIMEOUT).build() else { return };
    let every = period();
    loop {
        let pause = match beat(&client, &access, every).await {
            Ok(found) => {
                people.send_if_modified(|known| std::mem::replace(known, Some(found)) != Some(found));
                every
            }
            Err(pause) => pause.max(every),
        };
        // Un peu de hasard, pour que les applis n'appellent pas toutes ensemble.
        sleep(pause.mul_f64(rand::random_range(1.0..1.2))).await;
    }
}

/// En cas d'échec, renvoie le temps à attendre au moins.
async fn beat(client: &Client, access: &Access, every: Duration) -> Result<usize, Duration> {
    let url = format!("{}/v10/applications/{}/emojis", access.api, access.application_id);
    let request = |method: Method, path: &str| {
        client
            .request(method, format!("{url}{path}"))
            .header(header::AUTHORIZATION, format!("Bot {}", access.token))
            .header(header::USER_AGENT, crate::discord::USER_AGENT)
    };

    let response = send(request(Method::GET, "")).await?;
    // L'heure de Discord : celle des PC n'est pas toujours juste.
    let date = response.headers().get(header::DATE).and_then(|d| d.to_str().ok()).and_then(|d| httpdate::parse_http_date(d).ok());
    let now = date.and_then(|d| d.duration_since(UNIX_EPOCH).ok()).ok_or(every)?.as_secs();
    let list: Value = response.json().await.map_err(|_| every)?;
    let beacons: Vec<Beacon> = list["items"].as_array().ok_or(every)?.iter().filter_map(Beacon::parse).collect();

    let name = beacon_name(&access.instance, now);
    let own = match beacons.iter().find(|b| b.instance == access.instance) {
        Some(own) => {
            send(request(Method::PATCH, &format!("/{}", own.emoji)).json(&json!({ "name": name }))).await?;
            own.emoji.clone()
        }
        None => {
            let image = format!("data:image/png;base64,{}", STANDARD.encode(include_bytes!("../icons/tray.png")));
            let created = send(request(Method::POST, "").json(&json!({ "name": name, "image": image }))).await?;
            let created: Value = created.json().await.map_err(|_| every)?;
            created["id"].as_str().ok_or(every)?.to_owned()
        }
    };
    *OWN.lock().unwrap() = Some(request(Method::DELETE, &format!("/{own}")));

    // Trois tours manqués : l'appli a planté, ou le PC s'est éteint d'un coup.
    let alive = every.as_secs() * 3 + 1;
    let abandoned = beacons.iter().filter(|b| b.instance != access.instance && now.saturating_sub(b.seen) > alive * 10);
    for beacon in abandoned.take(CLEANED) {
        // Une autre appli l'a peut-être déjà effacée.
        let _ = request(Method::DELETE, &format!("/{}", beacon.emoji)).send().await;
    }
    Ok(count(&beacons, &access.instance, now, alive))
}

async fn send(request: RequestBuilder) -> Result<Response, Duration> {
    let response = request.send().await.map_err(|_| Duration::ZERO)?;
    if response.status() == StatusCode::TOO_MANY_REQUESTS {
        let wait = response.headers().get(header::RETRY_AFTER).and_then(|v| v.to_str().ok()?.parse::<f64>().ok());
        return Err(Duration::try_from_secs_f64(wait.unwrap_or(0.0)).unwrap_or_default());
    }
    response.error_for_status().map_err(|_| Duration::ZERO)
}

/// Efface la balise : les autres n'ont pas à attendre qu'elle soit périmée.
pub async fn leave() {
    let own = OWN.lock().unwrap().take();
    if let Some(request) = own {
        let _ = timeout(LEAVE_TIMEOUT, request.send()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn beacons(names: &[&str]) -> Vec<Beacon> {
        names.iter().filter_map(|name| Beacon::parse(&json!({ "id": "1", "name": name }))).collect()
    }

    #[test]
    fn compte_les_balises_recentes() {
        let list = beacons(&["livechat_aaaa_1000", "livechat_bbbb_900", "livechat_cccc_100", "livechat_bbbb_950"]);
        assert_eq!(count(&list, "aaaa", 1000, 271), 2);
        assert_eq!(count(&list, "nouveau", 1000, 271), 3);
        assert_eq!(count(&[], "aaaa", 1000, 271), 1);
    }

    #[test]
    fn ignore_les_autres_emojis() {
        assert!(beacons(&["LUL", "livechat_", "livechat_logo", "livechat_a_b"]).is_empty());
        let name = beacon_name(&new_instance(), 1_800_000_000);
        assert!(name.len() <= 32 && beacons(&[&name]).len() == 1);
    }

    #[test]
    fn accorde_le_statut() {
        assert_eq!(describe(1), "1 personne sur LiveChat");
        assert_eq!(describe(2), "2 personnes sur LiveChat");
    }
}
