//! Compte les applis ouvertes avec le même bot.
//!
//! LiveChat n'a pas de serveur : chaque appli garde une balise chez Discord, et
//! toutes comptent les balises récentes. Une balise est un « emoji d'application »,
//! que personne ne voit dans Discord et qui ne demande aucune autorisation. Son nom
//! contient un identifiant tiré au hasard et l'heure du dernier signe de vie. Pendant
//! une lecture s'y ajoute un code du média, pour compter qui le regarde.

use std::{
    collections::HashSet,
    sync::Mutex,
    time::{Duration, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, header};
use serde_json::{Value, json};
use tokio::{
    sync::{mpsc, watch},
    time::{Instant, sleep, timeout},
};

const PREFIX: &str = "livechat_";
const EVERY: Duration = Duration::from_secs(90);
/// Pendant une lecture, on veut savoir assez vite qui regarde. À plusieurs, chacun
/// demande moins souvent : toutes les applis partagent la même limite chez Discord.
const WATCHING_EVERY: Duration = Duration::from_secs(4);
const WATCHING_PER_PERSON: Duration = Duration::from_millis(400);
/// Le temps que les autres applis lancent le même média.
const SETTLE: Duration = Duration::from_millis(1500);
const INSTANCE_LENGTH: usize = 8;
const TAG_LENGTH: u32 = 4;
const TIMEOUT: Duration = Duration::from_secs(20);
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
    /// Code du média à l'écran.
    pub watching: watch::Receiver<Option<String>>,
}

/// Combien de personnes regardent un média, celle-ci comprise.
#[derive(Debug)]
pub struct Viewers {
    pub tag: String,
    pub count: usize,
}

struct Beacon {
    emoji: String,
    instance: String,
    tag: Option<String>,
    seen: u64,
}

impl Beacon {
    fn parse(emoji: &Value) -> Option<Self> {
        let (who, seen) = emoji["name"].as_str()?.strip_prefix(PREFIX)?.split_once('_')?;
        // Le code suit l'identifiant sans séparateur : la 2.1 compte ainsi toujours juste.
        let (instance, tag) = who.split_at_checked(INSTANCE_LENGTH).unwrap_or((who, ""));
        Some(Self {
            emoji: emoji["id"].as_str()?.into(),
            instance: instance.into(),
            tag: (!tag.is_empty()).then(|| tag.into()),
            seen: seen.parse().ok()?,
        })
    }
}

fn beacon_name(instance: &str, tag: Option<&str>, now: u64) -> String {
    format!("{PREFIX}{instance}{}_{now}", tag.unwrap_or_default())
}

/// Code court d'un média, le même dans toutes les applis (FNV-1a).
pub fn tag(key: &str) -> String {
    let hash = key.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    let digit = |i| char::from_digit(((hash >> 16) / 36_u64.pow(i) % 36) as u32, 36).unwrap_or('0');
    (0..TAG_LENGTH).map(digit).collect()
}

/// Combien d'applis regardent `tag`, celle-ci comprise.
fn count_viewers(beacons: &[Beacon], instance: &str, tag: &str, now: u64, alive: u64) -> usize {
    let same = |b: &&Beacon| b.instance != instance && b.tag.as_deref() == Some(tag);
    let others = beacons.iter().filter(same).filter(|b| now.saturating_sub(b.seen) <= alive);
    others.map(|b| &b.instance).collect::<HashSet<_>>().len() + 1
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
pub async fn watch(mut access: Access, people: watch::Sender<Option<usize>>, viewers: mpsc::UnboundedSender<Viewers>) {
    let Ok(client) = Client::builder().timeout(TIMEOUT).build() else { return };
    let every = period();
    let mut announced = None;
    let mut no_write_until = None;
    loop {
        let tag = access.watching.borrow_and_update().clone();
        // Un peu de hasard, pour que les applis n'appellent pas toutes ensemble.
        let jitter = rand::random_range(1.0..1.2);
        let found = match beat(&client, &access, tag.as_deref(), every, &mut no_write_until).await {
            Ok(found) => found,
            Err(pause) => {
                let least = if tag.is_some() { WATCHING_EVERY.min(every) } else { every };
                sleep(pause.max(least).mul_f64(jitter)).await;
                continue;
            }
        };
        people.send_if_modified(|known| known.replace(found.people) != Some(found.people));
        // Au premier tour, les autres viennent sans doute juste de commencer aussi.
        let first = std::mem::replace(&mut announced, tag.clone()) != tag;
        let pause = match tag {
            None => every,
            Some(_) if first => SETTLE,
            Some(tag) => {
                let _ = viewers.send(Viewers { tag, count: found.viewers });
                WATCHING_EVERY.max(WATCHING_PER_PERSON * found.people as u32).min(every)
            }
        };
        tokio::select! {
            () = sleep(pause.mul_f64(jitter)) => {}
            changed = access.watching.changed() => {
                if changed.is_err() {
                    return;
                }
                // Laisse passer les changements rapprochés, comme une fin suivie d'un début.
                sleep(Duration::from_millis(rand::random_range(200..700))).await;
            }
        }
    }
}

struct Count {
    people: usize,
    viewers: usize,
}

/// En cas d'échec, renvoie le temps à attendre au moins.
async fn beat(
    client: &Client,
    access: &Access,
    tag: Option<&str>,
    every: Duration,
    no_write_until: &mut Option<Instant>,
) -> Result<Count, Duration> {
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

    let name = beacon_name(&access.instance, tag, now);
    let own = match beacons.iter().find(|b| b.instance == access.instance) {
        Some(own) => {
            // Pendant une lecture on compte souvent, sans réécrire la balise à chaque fois.
            let outdated = own.tag.as_deref() != tag || now.saturating_sub(own.seen) * 2 >= every.as_secs();
            if outdated && no_write_until.is_none_or(|until| until <= Instant::now()) {
                let renamed = send(request(Method::PATCH, &format!("/{}", own.emoji)).json(&json!({ "name": name }))).await;
                // Écrire est plus limité que lire : on continue de compter en attendant.
                *no_write_until = renamed.err().map(|pause| Instant::now() + pause);
            }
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
    Ok(Count {
        people: count(&beacons, &access.instance, now, alive),
        viewers: tag.map_or(0, |tag| count_viewers(&beacons, &access.instance, tag, now, alive)),
    })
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
        for tag in [None, Some(tag("1:a:2"))] {
            let name = beacon_name("0a1b2c3d", tag.as_deref(), 1_800_000_000);
            let found = beacons(&[&name]);
            assert!(name.len() <= 32 && found.len() == 1);
            assert_eq!((found[0].instance.as_str(), &found[0].tag, found[0].seen), ("0a1b2c3d", &tag, 1_800_000_000));
        }
    }

    #[test]
    fn compte_qui_regarde() {
        let list = beacons(&[
            "livechat_aaaaaaaamed1_1000", "livechat_bbbbbbbbmed1_950", "livechat_ccccccccmed2_1000",
            "livechat_dddddddd_1000", "livechat_eeeeeeeemed1_100",
        ]);
        assert_eq!(count(&list, "aaaaaaaa", 1000, 271), 4);
        assert_eq!(count_viewers(&list, "aaaaaaaa", "med1", 1000, 271), 2);
        assert_eq!(count_viewers(&list, "cccccccc", "med2", 1000, 271), 1);
        // Pas encore annoncée, mais elle regarde bien.
        assert_eq!(count_viewers(&list, "dddddddd", "med1", 1000, 271), 3);
    }

    #[test]
    fn un_media_garde_le_meme_code() {
        assert_eq!(tag("1:a:2"), tag("1:a:2"));
        assert_ne!(tag("1:a:2"), tag("1:a:3"));
        assert!(tag("1:a:2").len() == 4 && tag("1:a:2").bytes().all(|b| b.is_ascii_alphanumeric()));
    }

    #[test]
    fn accorde_le_statut() {
        assert_eq!(describe(1), "1 personne sur LiveChat");
        assert_eq!(describe(2), "2 personnes sur LiveChat");
    }
}
