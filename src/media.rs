//! Médias affichables d'un message Discord.

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use url::Url;

use crate::{
    crowd,
    links::{self, Link},
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Vidéo ou son.
    #[default]
    Video,
    Image,
    /// Gif : vidéo muette en boucle.
    Loop,
    /// Lecteur officiel de YouTube ou TikTok.
    Embed,
    Text,
}

/// Texte écrit sur le site d'où vient le média.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Post {
    pub name: String,
    pub handle: String,
    pub avatar: Option<String>,
    pub text: String,
}

/// Un média à jouer. Les `sources` sont essayées dans l'ordre, puis `backup`.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Item {
    pub id: u64,
    #[serde(skip)]
    pub message_id: String,
    /// Code du média, le même chez tout le monde : sert à compter qui le regarde.
    #[serde(skip)]
    pub tag: Option<String>,
    /// D'où vient le média.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    pub author: String,
    pub avatar: Option<String>,
    pub text: String,
    pub kind: Kind,
    pub sources: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tweet: Option<Post>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub player: Option<Player>,
}

/// Lecteur officiel d'un site. Pour TikTok, il sert de secours au fichier.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Player {
    pub site: &'static str,
    pub url: String,
    pub vertical: bool,
    pub photo: bool,
}

/// Un média reçu, dont le lien reste parfois à résoudre.
#[derive(Clone, Debug)]
pub struct Found {
    /// Stable entre la création du message et ses mises à jour, car Discord
    /// ajoute souvent les aperçus de liens après coup.
    pub key: String,
    pub item: Item,
    pub link: Option<Link>,
    /// Texte seul, mais Discord peut encore y ajouter l'aperçu d'un lien.
    pub may_embed: bool,
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("expression valide")
}

static PLAYABLE_EXT: LazyLock<Regex> =
    LazyLock::new(|| regex(r"(?i)\.(mp4|webm|mov|m4v|ogv|mkv|mp3|wav|ogg|oga|opus|m4a|aac|flac)$"));
static IMAGE_EXT: LazyLock<Regex> = LazyLock::new(|| regex(r"(?i)\.(png|jpe?g|webp|avif|bmp|gif)$"));
static EXTENSION: LazyLock<Regex> = LazyLock::new(|| regex(r"\.\w+$"));

/// Hôtes que l'on accepte de contacter directement. Pour tout le reste, on ne
/// passe que par le proxy de Discord : sinon n'importe quel lien posté dans le
/// salon révélerait l'adresse IP de tout le monde à un site inconnu.
const DIRECT_HOSTS: [&str; 5] = ["cdn.discordapp.com", "media.discordapp.net", "tenor.com", "giphy.com", "klipy.com"];

/// Origine d'un fichier posté tel quel dans le salon.
pub const SENT: &str = "Envoyé sur Discord";

fn is_direct(value: &str) -> bool {
    let Ok(url) = Url::parse(value) else { return false };
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https"
        && DIRECT_HOSTS.iter().any(|h| host.strip_suffix(h).is_some_and(|rest| rest.is_empty() || rest.ends_with('.')))
}

/// Un son se lit comme une vidéo sans image : la fenêtre affiche alors son nom.
fn kind_of_attachment(file: &Value) -> Option<Kind> {
    let kind = file["content_type"].as_str().unwrap_or_default().to_lowercase();
    let name = file["filename"].as_str().unwrap_or_default();
    if kind.starts_with("video/") || kind.starts_with("audio/") {
        Some(Kind::Video)
    } else if kind.starts_with("image/") {
        (!kind.starts_with("image/svg")).then_some(Kind::Image)
    } else if !kind.is_empty() {
        None
    } else if PLAYABLE_EXT.is_match(name) {
        Some(Kind::Video)
    } else {
        IMAGE_EXT.is_match(name).then_some(Kind::Image)
    }
}

/// Discord remplace les espaces et les accents dans `filename`, mais garde le
/// vrai titre à part.
fn display_name(file: &Value) -> String {
    let name = file["filename"].as_str().unwrap_or_default();
    let Some(title) = file["title"].as_str().filter(|t| !t.is_empty()) else { return name.into() };
    let extension = EXTENSION.find(name).map_or("", |m| m.as_str());
    if title.to_lowercase().ends_with(&extension.to_lowercase()) { title.into() } else { format!("{title}{extension}") }
}

/// Nom du site d'un aperçu, montré à côté de l'auteur.
fn site_name(embed: &Value) -> Option<String> {
    let url = Url::parse(embed["url"].as_str()?).ok()?;
    let host = url.host_str()?;
    let host = host.strip_prefix("www.").unwrap_or(host);
    let is = |site: &str| host.strip_suffix(site).is_some_and(|rest| rest.is_empty() || rest.ends_with('.'));
    let known = [
        ("tenor.com", "Tenor"),
        ("giphy.com", "Giphy"),
        ("klipy.com", "Klipy"),
        ("discordapp.com", "Discord"),
        ("discordapp.net", "Discord"),
    ];
    Some(known.iter().find(|(site, _)| is(site)).map_or(host, |(_, name)| *name).to_owned())
}

fn embed_sources(media: &Value) -> Vec<String> {
    let mut sources = Vec::new();
    if let Some(proxy) = media["proxy_url"].as_str() {
        sources.push(proxy.to_owned());
    }
    if let Some(url) = media["url"].as_str().filter(|url| is_direct(url)) {
        if !sources.iter().any(|s| s == url) {
            sources.push(url.to_owned());
        }
    }
    sources
}

fn from_embed(embed: &Value) -> Option<(Kind, Vec<String>)> {
    // Un lecteur web (Vimeo, Dailymotion…) n'a pas de version proxy : aucune
    // source exploitable, donc rien n'est renvoyé.
    let video = embed_sources(&embed["video"]);
    if !video.is_empty() {
        return Some((if embed["type"] == "gifv" { Kind::Loop } else { Kind::Video }, video));
    }
    if embed["type"] != "image" {
        return None;
    }
    let image = if embed["image"].is_object() { &embed["image"] } else { &embed["thumbnail"] };
    Some((Kind::Image, embed_sources(image))).filter(|(_, sources)| !sources.is_empty())
}

/// Texte du message sans les liens ni les codes d'émojis.
fn caption(text: &str) -> String {
    static STEPS: LazyLock<[(Regex, &str); 5]> = LazyLock::new(|| {
        [
            (regex(r"<a?:(\w+):\d+>"), ":$1:"),
            (regex(r"https?://\S+"), ""),
            (regex(r"[^\S\n]+"), " "),
            (regex(r" ?\n ?"), "\n"),
            (regex(r"\n{3,}"), "\n\n"),
        ]
    });
    let clean = STEPS.iter().fold(text.to_owned(), |text, (find, by)| find.replace_all(&text, *by).into_owned());
    clean.trim().to_owned()
}

fn avatar(message: &Value) -> Option<String> {
    let user = &message["author"];
    let id = user["id"].as_str()?;
    let member = message["member"]["avatar"].as_str().zip(message["guild_id"].as_str());
    Some(if let Some((hash, guild)) = member {
        format!("https://cdn.discordapp.com/guilds/{guild}/users/{id}/avatars/{hash}.png?size=128")
    } else if let Some(hash) = user["avatar"].as_str() {
        format!("https://cdn.discordapp.com/avatars/{id}/{hash}.png?size=128")
    } else {
        let index = (id.parse::<u64>().ok()? >> 22) % 6;
        format!("https://cdn.discordapp.com/embed/avatars/{index}.png")
    })
}

/// Liste les médias d'un message, tweets d'abord puis dans l'ordre : l'appli joue
/// le premier qui marche. `text` est son contenu avec les
/// mentions déjà remplacées par des noms. Un message sans média donne un seul
/// élément de texte.
pub fn extract(message: &Value, text: &str) -> Vec<Found> {
    let message_id = message["id"].as_str().unwrap_or_default().to_owned();
    let names = [&message["member"]["nick"], &message["author"]["global_name"], &message["author"]["username"]];
    let base = Item {
        message_id: message_id.clone(),
        author: names.iter().find_map(|n| n.as_str()).unwrap_or_default().to_owned(),
        avatar: avatar(message),
        text: caption(text),
        ..Item::default()
    };
    let content = message["content"].as_str().unwrap_or_default();
    let list = |key: &str| message[key].as_array().map(Vec::as_slice).unwrap_or_default();
    let mut found = Vec::new();
    let mut add = |key: String, item: Item, link: Option<Link>, may_embed: bool| {
        let key = format!("{message_id}:{key}");
        let item = Item { tag: Some(crowd::tag(&key)), ..item };
        found.push(Found { key, item, link, may_embed });
    };

    let file_item = |kind, url: &str, file| Item {
        kind,
        sources: vec![url.into()],
        name: Some(display_name(file)),
        origin: Some(SENT.into()),
        ..base.clone()
    };
    let mut count = 0;
    for file in list("attachments") {
        if let (Some(kind), Some(url)) = (kind_of_attachment(file), file["url"].as_str()) {
            let key = format!("a:{}", file["id"].as_str().unwrap_or(url));
            add(key, file_item(kind, url, file), None, false);
            count += 1;
        }
    }
    for link in links::find(content) {
        let item = Item { origin: Some(link.site().into()), ..base.clone() };
        add(format!("l:{}", link.key()), item, Some(link), false);
        count += 1;
    }
    for embed in list("embeds") {
        let url = embed["url"].as_str().unwrap_or_default();
        if links::parse(url).is_some() {
            continue; // déjà traité comme lien
        }
        if let Some((kind, sources)) = from_embed(embed) {
            let key = format!("e:{}", if url.is_empty() { &sources[0] } else { url });
            add(key, Item { kind, sources, origin: site_name(embed), ..base.clone() }, None, false);
            count += 1;
        }
    }
    if count == 0 && !base.text.is_empty() {
        add("t".into(), Item { kind: Kind::Text, ..base }, None, regex(r"https?://").is_match(content));
    }
    found.sort_by_key(|f| !matches!(f.link, Some(Link::Twitter { .. })));
    found
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn found(content: &str, attachments: Value, embeds: Value) -> Vec<Found> {
        let message = json!({
            "id": "1", "content": content, "attachments": attachments, "embeds": embeds,
            "author": { "id": "100000000000000002", "username": "bob", "global_name": "Bob" }, "member": { "nick": "Bobby" },
        });
        extract(&message, content)
    }

    fn file(name: &str, kind: Option<&str>) -> Value {
        json!({ "id": name, "filename": name, "content_type": kind, "url": format!("https://cdn.discordapp.com/{name}") })
    }

    #[test]
    fn garde_les_medias_joints_dans_l_ordre() {
        let files = json!([
            file("a.mp4", Some("video/mp4")), file("b.gif", Some("image/gif")), file("c.pdf", Some("application/pdf")),
            file("d.MOV", None), file("e.svg", Some("image/svg+xml")),
        ]);
        let items = found("regarde <:kek:123> https://exemple.fr/x", files, json!([]));
        assert_eq!(items.iter().map(|f| f.item.kind).collect::<Vec<_>>(), [Kind::Video, Kind::Image, Kind::Video]);
        assert_eq!(items[0].item.author, "Bobby");
        assert_eq!(items[0].item.text, "regarde :kek:");
        assert_eq!(items[0].item.origin.as_deref(), Some(SENT));
        assert_ne!(items[0].item.tag, items[1].item.tag);
    }

    #[test]
    fn un_son_garde_son_vrai_nom() {
        let mut titled = file("t_dr_le.mp3", Some("audio/mpeg"));
        titled["title"] = json!("Été drôle");
        let items = found("", json!([titled, file("note.OGG", None)]), json!([]));
        assert_eq!(items[0].item.name.as_deref(), Some("Été drôle.mp3"));
        assert_eq!(items[1].item.name.as_deref(), Some("note.OGG"));
    }

    #[test]
    fn un_gif_tenor_devient_une_boucle() {
        let embeds = json!([{ "type": "gifv", "url": "https://tenor.com/view/x", "video": {
            "url": "https://media.tenor.com/x.mp4", "proxy_url": "https://images-ext-1.discordapp.net/x.mp4" } }]);
        let items = found("https://tenor.com/view/x", json!([]), embeds);
        assert_eq!(items[0].item.kind, Kind::Loop);
        assert_eq!(items[0].item.origin.as_deref(), Some("Tenor"));
        assert_eq!(items[0].item.sources, ["https://images-ext-1.discordapp.net/x.mp4", "https://media.tenor.com/x.mp4"]);
    }

    #[test]
    fn ne_contacte_jamais_directement_un_site_inconnu() {
        let embeds = json!([
            { "type": "video", "url": "https://pirate.example/v", "video": { "url": "https://pirate.example/v.mp4" } },
            { "type": "video", "url": "https://eviltenor.com/v", "video": { "url": "https://eviltenor.com/v.mp4" } },
            { "type": "image", "url": "https://pirate.example/i.png", "thumbnail": { "url": "https://pirate.example/i.png" } },
        ]);
        assert!(found("", json!([]), embeds).is_empty());
    }

    #[test]
    fn donne_le_site_d_un_apercu() {
        let site = |url: &str| site_name(&json!({ "url": url }));
        assert_eq!(site("https://media.tenor.com/x.gif").as_deref(), Some("Tenor"));
        assert_eq!(site("https://cdn.discordapp.com/x.mp4").as_deref(), Some("Discord"));
        assert_eq!(site("https://www.streamable.com/x").as_deref(), Some("streamable.com"));
        assert_eq!(site("https://pastenor.com/x").as_deref(), Some("pastenor.com"));
        assert_eq!(site(""), None);
    }

    #[test]
    fn un_lien_connu_ne_passe_qu_une_fois() {
        let url = "https://x.com/bob/status/123";
        let embeds = json!([{ "type": "rich", "url": url, "video": { "url": url, "proxy_url": "https://images-ext-1.discordapp.net/v" } }]);
        let items = found(&format!("mdr {url}"), json!([]), embeds);
        assert_eq!(items.len(), 1);
        assert_eq!((items[0].key.as_str(), items[0].item.text.as_str()), ("1:l:twitter:123", "mdr"));
        assert_eq!(items[0].item.origin.as_deref(), Some("Twitter"));
    }

    #[test]
    fn un_tweet_passe_avant_le_reste() {
        let files = json!([file("a.mp4", Some("video/mp4"))]);
        let items = found("https://youtu.be/jNQXAC9IVRw https://x.com/bob/status/123", files, json!([]));
        let keys: Vec<_> = items.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(keys, ["1:l:twitter:123", "1:a:a.mp4", "1:l:youtube:jNQXAC9IVRw"]);
    }

    #[test]
    fn un_message_sans_media_donne_son_texte() {
        let items = found("salut\n\n\n\nça va", json!([]), json!([]));
        assert_eq!((items[0].item.kind, items[0].item.text.as_str(), items[0].may_embed), (Kind::Text, "salut\n\nça va", false));
        assert!(found("mdr https://exemple.fr", json!([]), json!([]))[0].may_embed);
        assert!(found("https://exemple.fr", json!([]), json!([])).is_empty());
    }
}
