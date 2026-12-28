//! Liens Twitter, YouTube, TikTok et Instagram.

use std::{sync::LazyLock, time::Duration};

use regex::Regex;
use reqwest::redirect::Policy;
use serde_json::Value;
use url::Url;

use crate::media::{Item, Kind, Player, Post};

const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_BITRATE: u64 = 5_000_000;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

macro_rules! regex {
    ($pattern:expr) => {{
        static REGEX: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).expect("expression valide"));
        &*REGEX
    }};
}

/// Adresses des sites. Les tests les remplacent par un serveur local.
pub struct Hosts {
    pub tweet: String,
    pub tweet_backup: String,
    pub youtube: String,
    pub tiktok: String,
    pub tiktok_short: String,
    pub tiktok_file: String,
    pub instagram: String,
}

impl Default for Hosts {
    fn default() -> Self {
        Self {
            tweet: "https://cdn.syndication.twimg.com".into(),
            tweet_backup: "https://api.fxtwitter.com".into(),
            youtube: "https://www.youtube-nocookie.com".into(),
            tiktok: "https://www.tiktok.com".into(),
            tiktok_short: "https://vm.tiktok.com".into(),
            tiktok_file: "https://offload.tnktok.com".into(),
            instagram: "https://www.oginstagram.com".into(),
        }
    }
}

impl Hosts {
    #[cfg(feature = "test-port")]
    pub fn local(base: &str) -> Self {
        let host = |name: &str| format!("{base}/{name}");
        Self {
            tweet: host("tweet"),
            tweet_backup: host("tweetBackup"),
            youtube: host("youtube"),
            tiktok: host("tiktok"),
            tiktok_short: host("tiktokShort"),
            tiktok_file: host("tiktokFile"),
            instagram: host("instagram"),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Link {
    Twitter { id: String },
    YouTube { id: String, vertical: bool, start: u64 },
    TikTok { id: String, photo: bool },
    TikTokShort { id: String },
    Instagram { id: String },
}

impl Link {
    pub fn site(&self) -> &'static str {
        match self {
            Link::Twitter { .. } => "Twitter",
            Link::YouTube { .. } => "YouTube",
            Link::TikTok { .. } | Link::TikTokShort { .. } => "TikTok",
            Link::Instagram { .. } => "Instagram",
        }
    }

    pub fn key(&self) -> String {
        match self {
            Link::Twitter { id } => format!("twitter:{id}"),
            Link::YouTube { id, .. } => format!("youtube:{id}"),
            Link::TikTok { id, .. } | Link::TikTokShort { id } => format!("tiktok:{id}"),
            Link::Instagram { id } => format!("instagram:{id}"),
        }
    }
}

fn start_seconds(value: &str) -> u64 {
    let Some(parts) = regex!(r"^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$").captures(value) else { return 0 };
    let part = |i| parts.get(i).and_then(|m| m.as_str().parse::<u64>().ok()).unwrap_or(0);
    part(1) * 3600 + part(2) * 60 + part(3)
}

fn capture(pattern: &Regex, text: &str) -> Option<String> {
    Some(pattern.captures(text)?.get(1)?.as_str().to_owned())
}

/// Reconnaît un lien pris en charge ; `None` pour tout le reste.
pub fn parse(value: &str) -> Option<Link> {
    let url = Url::parse(value).ok()?;
    let host = url.host_str()?.to_lowercase();
    let path = url.path();
    let query = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());

    if regex!(r"(^|\.)(twitter|x|fxtwitter|vxtwitter|fixupx|fixvx|twittpr)\.com$").is_match(&host) {
        return capture(regex!(r"/status(?:es)?/(\d{1,19})"), path).map(|id| Link::Twitter { id });
    }
    if regex!(r"(^|\.)(youtube|youtube-nocookie)\.com$|^youtu\.be$").is_match(&host) {
        let id = if host == "youtu.be" {
            path[1..].to_owned()
        } else {
            capture(regex!(r"^/(?:shorts|live|embed)/([^/]+)"), path).or_else(|| query("v"))?
        };
        return regex!(r"^[\w-]{11}$").is_match(&id).then(|| Link::YouTube {
            id,
            vertical: path.starts_with("/shorts/"),
            start: start_seconds(&query("t").or_else(|| query("start")).unwrap_or_default()),
        });
    }
    if is_tiktok(&host) {
        if let Some(post) = regex!(r"/(video|photo)/(\d{5,25})").captures(path) {
            return Some(Link::TikTok { id: post[2].to_owned(), photo: &post[1] == "photo" });
        }
        let short = if host.starts_with("vm.") || host.starts_with("vt.") { regex!(r"^/(\w+)") } else { regex!(r"^/t/(\w+)") };
        return capture(short, path).map(|id| Link::TikTokShort { id });
    }
    if regex!(r"(^|\.)([a-z]{2})?instagram\.com$").is_match(&host) {
        return capture(regex!(r"^/(?:[\w.]+/)?(?:p|reels?|tv)/([\w-]{5,40})"), path).map(|id| Link::Instagram { id });
    }
    None
}

fn is_tiktok(host: &str) -> bool {
    regex!(r"(^|\.)(tiktok|vxtiktok|tnktok)\.com$").is_match(host)
}

/// Liens d'un message, sans doublon. `<lien>` est ignoré, comme les aperçus de Discord.
pub fn find(text: &str) -> Vec<Link> {
    let text = regex!(r"<https?:[^>]*>").replace_all(text, " ");
    let mut links: Vec<Link> = Vec::new();
    for raw in regex!(r"https?://[^\s<>|)\]]+").find_iter(&text) {
        if let Some(link) = parse(raw.as_str()) {
            if links.iter().all(|l| l.key() != link.key()) {
                links.push(link);
            }
        }
    }
    links
}

/* ---------- Outils ---------- */

fn decode_entities(text: &str) -> String {
    regex!(r"&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|lt|gt|quot|amp);")
        .replace_all(text, |found: &regex::Captures| {
            let code = found.get(1).map(|m| (m, 10)).or_else(|| found.get(2).map(|m| (m, 16)));
            if let Some((digits, radix)) = code {
                let letter = u32::from_str_radix(digits.as_str(), radix).ok().and_then(char::from_u32);
                return letter.map_or_else(|| found[0].to_owned(), String::from);
            }
            match &found[0] {
                "&lt;" => "<",
                "&gt;" => ">",
                "&quot;" => "\"",
                _ => "&",
            }
            .to_owned()
        })
        .into_owned()
}

fn text_of(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

pub struct Resolver {
    pub hosts: Hosts,
    client: reqwest::Client,
    no_redirect: reqwest::Client,
}

impl Resolver {
    pub fn new(hosts: Hosts) -> Self {
        let builder = || reqwest::Client::builder().timeout(TIMEOUT).user_agent(concat!("LiveChat/", env!("CARGO_PKG_VERSION")));
        Self {
            hosts,
            client: builder().build().expect("client HTTP"),
            no_redirect: builder().redirect(Policy::none()).build().expect("client HTTP"),
        }
    }

    /// Transforme un lien en médias prêts à jouer, qui reprennent l'auteur et le
    /// texte de `base`. Un lien qui ne répond pas ne donne rien.
    pub async fn resolve(&self, link: &Link, base: &Item) -> Vec<Item> {
        let found = match link {
            Link::Twitter { id } => self.tweet(id, base).await,
            Link::YouTube { id, vertical, start } => Ok(vec![self.youtube(id, *vertical, *start, base)]),
            Link::TikTok { id, photo } => Ok(vec![self.tiktok(id, *photo, base)]),
            Link::TikTokShort { id } => self.expand_tiktok(id).await.map(|post| {
                post.map(|(id, photo)| self.tiktok(&id, photo, base)).into_iter().collect()
            }),
            Link::Instagram { id } => self.instagram(id, base).await,
        };
        found.unwrap_or_else(|error| {
            eprintln!("Lien {} : {error}", link.key());
            Vec::new()
        })
    }

    async fn get(&self, url: &str) -> Result<reqwest::Response> {
        Ok(self.client.get(url).send().await?.error_for_status()?)
    }

    fn youtube(&self, id: &str, vertical: bool, start: u64, base: &Item) -> Item {
        let options = "enablejsapi=1&controls=0&rel=0&playsinline=1&iv_load_policy=3&disablekb=1&fs=0";
        let start = if start > 0 { format!("&start={start}") } else { String::new() };
        let url = format!("{}/embed/{id}?{options}{start}", self.hosts.youtube);
        Item { kind: Kind::Embed, player: Some(Player { site: "youtube", url, vertical, photo: false }), ..base.clone() }
    }

    /* ---------- TikTok ---------- */

    fn tiktok(&self, id: &str, photo: bool, base: &Item) -> Item {
        // Sans `autoplay`, le lecteur attend un vrai clic. Il démarre muet.
        let url = format!("{}/player/v1/{id}?controls=0&rel=0&autoplay=1", self.hosts.tiktok);
        let player = Some(Player { site: "tiktok", url, vertical: true, photo });
        if photo {
            return Item { kind: Kind::Embed, player, ..base.clone() };
        }
        // Le lecteur officiel échoue souvent : on prend d'abord le fichier chez fxTikTok.
        let file = format!("{}/generate/video/{id}", self.hosts.tiktok_file);
        Item { kind: Kind::Video, sources: vec![file], player, ..base.clone() }
    }

    /// Suit un lien court sans jamais sortir de TikTok.
    async fn expand_tiktok(&self, id: &str) -> Result<Option<(String, bool)>> {
        let mut url = Url::parse(&format!("{}/{id}", self.hosts.tiktok_short))?;
        for _ in 0..4 {
            let response = self.no_redirect.get(url.clone()).send().await?;
            let Some(next) = response.headers().get("location") else { return Ok(None) };
            url = url.join(next.to_str()?)?;
            if let Some(Link::TikTok { id, photo }) = parse(url.as_str()) {
                return Ok(Some((id, photo)));
            }
            if !url.host_str().is_some_and(is_tiktok) {
                return Ok(None);
            }
        }
        Ok(None)
    }

    /* ---------- Twitter ---------- */

    async fn tweet(&self, id: &str, base: &Item) -> Result<Vec<Item>> {
        let official = format!("{}/tweet-result?id={id}&lang=fr&token={}", self.hosts.tweet, tweet_token(id));
        let mut found = match self.get_json(&official).await {
            Ok(tweet) => from_syndication(&tweet),
            Err(error) => {
                eprintln!("Tweet {id} : {error}");
                None
            }
        };
        // Twitter ne donne pas les tweets « sensibles » à son widget : FxTwitter, si.
        if found.as_ref().is_none_or(|tweet| tweet.truncated) {
            match self.get_json(&format!("{}/i/status/{id}", self.hosts.tweet_backup)).await {
                Ok(answer) => found = from_fxtwitter(&answer["tweet"]).or(found),
                Err(error) => eprintln!("Tweet {id} : {error}"),
            }
        }
        let Some(Tweet { post, media, .. }) = found else { return Ok(Vec::new()) };
        let item = |kind, sources| Item { kind, sources, tweet: Some(post.clone()), ..base.clone() };
        if media.is_empty() && !post.text.is_empty() {
            return Ok(vec![item(Kind::Text, Vec::new())]);
        }
        Ok(media.into_iter().map(|(kind, url)| item(kind, vec![url])).collect())
    }

    async fn get_json(&self, url: &str) -> Result<Value> {
        Ok(self.get(url).await?.json().await?)
    }

    /* ---------- Instagram ---------- */

    /// Le lecteur officiel d'Instagram refuse de lire les Reels hors du site : on
    /// passe par OGInstagram, qui donne la vidéo dans les balises de sa page.
    async fn instagram(&self, id: &str, base: &Item) -> Result<Vec<Item>> {
        let page = self.get(&format!("{}/p/{id}/", self.hosts.instagram)).await?.text().await?;
        let (kind, url, post) = from_og_page(&page, &self.hosts.instagram).ok_or("média introuvable")?;
        Ok(vec![Item { kind, sources: vec![url], tweet: Some(post), ..base.clone() }])
    }
}

struct Tweet {
    /// Le widget coupe les très longs tweets.
    truncated: bool,
    post: Post,
    media: Vec<(Kind, String)>,
}

/// Même calcul que le widget officiel de Twitter : `(id / 1e15 * π).toString(36)`
/// en JavaScript, sans les zéros ni la virgule.
fn tweet_token(id: &str) -> String {
    let value = id.parse::<f64>().unwrap_or_default() / 1e15 * std::f64::consts::PI;
    let digit = |d: f64| char::from_digit(d as u32, 36).unwrap_or('0');
    let mut whole = value.floor();
    let mut fraction = value - whole;
    let mut precision = (0.5 * (value.next_up() - value)).max(f64::MIN_POSITIVE);
    let mut decimals: Vec<u32> = Vec::new();
    while fraction >= precision {
        fraction *= 36.0;
        precision *= 36.0;
        let next = fraction.floor();
        decimals.push(next as u32);
        fraction -= next;
        if (fraction > 0.5 || (fraction == 0.5 && next as u32 % 2 == 1)) && fraction + precision > 1.0 {
            // Arrondi au supérieur, avec retenue.
            loop {
                match decimals.pop() {
                    None => {
                        whole += 1.0;
                        break;
                    }
                    Some(35) => {}
                    Some(last) => {
                        decimals.push(last + 1);
                        break;
                    }
                }
            }
            break;
        }
    }
    let mut text = String::new();
    while whole >= 1.0 {
        text.insert(0, digit(whole % 36.0));
        whole = (whole / 36.0).floor();
    }
    text.extend(decimals.into_iter().map(|d| digit(f64::from(d))));
    text.replace('0', "")
}

/// Meilleure version MP4 sans dépasser un débit raisonnable pour un coin d'écran.
fn pick_variant(variants: &Value) -> Option<String> {
    let bitrate = |v: &Value| v["bitrate"].as_u64().unwrap_or(0);
    let mut mp4: Vec<&Value> =
        variants.as_array()?.iter().filter(|v| v["content_type"] == "video/mp4" && v["url"].is_string()).collect();
    mp4.sort_by_key(|v| bitrate(v));
    let best = mp4.iter().rfind(|v| bitrate(v) <= MAX_BITRATE).or(mp4.first())?;
    Some(text_of(&best["url"]))
}

fn clean_tweet(text: &Value) -> String {
    let text = decode_entities(&regex!(r"https?://\S+").replace_all(text.as_str().unwrap_or_default(), ""));
    let text = regex!(r"[^\S\n]+").replace_all(&text, " ");
    regex!(r"\n{3,}").replace_all(&text, "\n\n").trim().to_owned()
}

fn from_syndication(tweet: &Value) -> Option<Tweet> {
    if tweet["__typename"] != "Tweet" {
        return None;
    }
    let own = tweet["mediaDetails"].as_array().filter(|list| !list.is_empty());
    let media = own.or_else(|| tweet["quoted_tweet"]["mediaDetails"].as_array());
    let user = &tweet["user"];
    Some(Tweet {
        truncated: !tweet["note_tweet"].is_null(),
        post: Post {
            name: text_of(&user["name"]),
            handle: text_of(&user["screen_name"]),
            avatar: user["profile_image_url_https"].as_str().map(Into::into),
            text: clean_tweet(&tweet["text"]),
        },
        media: media
            .into_iter()
            .flatten()
            .filter_map(|m| match m["type"].as_str()? {
                "photo" => Some((Kind::Image, m["media_url_https"].as_str()?.to_owned())),
                "animated_gif" => Some((Kind::Loop, pick_variant(&m["video_info"]["variants"])?)),
                _ => Some((Kind::Video, pick_variant(&m["video_info"]["variants"])?)),
            })
            .collect(),
    })
}

fn from_fxtwitter(tweet: &Value) -> Option<Tweet> {
    let author = tweet.get("author")?;
    let media = if tweet["media"].is_object() { &tweet["media"] } else { &tweet["quote"]["media"] };
    let list = |key: &str| media[key].as_array().cloned().unwrap_or_default();
    let videos = list("videos").into_iter().map(|v| (if v["type"] == "gif" { Kind::Loop } else { Kind::Video }, v));
    let photos = list("photos").into_iter().map(|p| (Kind::Image, p));
    Some(Tweet {
        truncated: false,
        post: Post {
            name: text_of(&author["name"]),
            handle: text_of(&author["screen_name"]),
            avatar: author["avatar_url"].as_str().map(Into::into),
            text: clean_tweet(&tweet["text"]),
        },
        media: videos.chain(photos).filter_map(|(kind, m)| Some((kind, m["url"].as_str()?.to_owned()))).collect(),
    })
}

fn from_og_page(page: &str, host: &str) -> Option<(Kind, String, Post)> {
    let tag = |name: &str| {
        let pattern = Regex::new(&format!(r#""og:{name}"[^>]*content="([^"]*)"#)).expect("expression valide");
        capture(&pattern, page).map(|text| decode_entities(&text)).filter(|text| !text.is_empty())
    };
    let (kind, url) = match tag("video") {
        Some(video) => (Kind::Video, video),
        None => (Kind::Image, tag("image")?),
    };
    if !url.strip_prefix(host)?.starts_with('/') {
        return None;
    }
    let title = tag("title").unwrap_or_default();
    let (name, handle) = match regex!(r"(?s)^(.*?) ?\(@([\w.]+)\)").captures(&title) {
        Some(parts) => (parts[1].to_owned(), parts[2].to_owned()),
        None => (title, String::new()),
    };
    // La description commence par une ligne de compteurs (j'aime, commentaires).
    let description = tag("description").unwrap_or_default();
    let text = regex!(r"^[^\n]*(?:❤️|💬)[^\n]*(?:\n+|$)").replace(&description, "").trim().to_owned();
    Some((kind, url, Post { name, handle, avatar: None, text }))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn reconnait_les_differentes_formes_de_liens() {
        for url in [
            "https://x.com/bob/status/123456?s=20",
            "https://twitter.com/bob/status/123456/video/1",
            "https://mobile.twitter.com/i/web/status/123456",
            "https://fxtwitter.com/bob/status/123456",
        ] {
            assert_eq!(parse(url), Some(Link::Twitter { id: "123456".into() }), "{url}");
        }
        let youtube = |vertical, start| Some(Link::YouTube { id: "jNQXAC9IVRw".into(), vertical, start });
        assert_eq!(parse("https://www.youtube.com/watch?v=jNQXAC9IVRw&list=x"), youtube(false, 0));
        assert_eq!(parse("https://youtu.be/jNQXAC9IVRw?t=1m30s"), youtube(false, 90));
        assert_eq!(parse("https://youtube.com/shorts/jNQXAC9IVRw"), youtube(true, 0));
        let id = "6718335390845095173".to_owned();
        assert_eq!(parse(&format!("https://www.tiktok.com/@bob/video/{id}")), Some(Link::TikTok { id, photo: false }));
        assert_eq!(parse("https://vm.tiktok.com/ZMabc123/"), Some(Link::TikTokShort { id: "ZMabc123".into() }));
        for url in [
            "https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc",
            "https://www.instagram.com/reels/Chunk8-jurw/",
            "https://instagram.com/bob.b/p/Chunk8-jurw/",
            "https://www.ddinstagram.com/p/Chunk8-jurw",
        ] {
            assert_eq!(parse(url), Some(Link::Instagram { id: "Chunk8-jurw".into() }), "{url}");
        }
    }

    #[test]
    fn ignore_les_autres_pages_et_les_sites_qui_imitent_les_vrais() {
        for url in [
            "https://x.com/bob",
            "https://www.youtube.com/@bob",
            "https://youtu.be/",
            "https://notx.com/bob/status/1",
            "https://x.com.pirate.example/bob/status/1",
            "https://www.tiktok.com/@bob",
            "https://www.instagram.com/bob/",
            "https://pasinstagram.com/p/Chunk8-jurw",
            "pas un lien",
        ] {
            assert_eq!(parse(url), None, "{url}");
        }
    }

    #[test]
    fn trouve_les_liens_sans_doublon_ni_chevrons() {
        let text = "mdr https://x.com/a/status/1 ||https://youtu.be/jNQXAC9IVRw|| https://twitter.com/a/status/1 <https://x.com/a/status/2>";
        assert_eq!(find(text).iter().map(Link::key).collect::<Vec<_>>(), ["twitter:1", "youtube:jNQXAC9IVRw"]);
    }

    #[test]
    fn calcule_le_meme_code_que_twitter() {
        assert_eq!(tweet_token("719944021058060289"), "1qtrrnvqpw");
        assert_eq!(tweet_token("1577855540407197696"), "3toz99oivuy");
        assert_eq!(tweet_token("463440424141459456"), "14fxvks611f");
        assert_eq!(tweet_token("20"), "6dq1a2xwd93");
    }

    #[test]
    fn tweet_garde_la_meilleure_video_raisonnable() {
        let mp4 = |bitrate: u64, name: &str| json!({ "content_type": "video/mp4", "bitrate": bitrate, "url": name });
        let tweet = from_syndication(&json!({
            "__typename": "Tweet", "text": "Regardez &amp; ça\n\nhttps://t.co/abc",
            "user": { "name": "Bob", "screen_name": "bob" },
            "mediaDetails": [
                { "type": "video", "video_info": { "variants": [
                    { "content_type": "application/x-mpegURL", "url": "a.m3u8" },
                    mp4(832_000, "petit"), mp4(25_128_000, "4k"), mp4(2_176_000, "moyen"),
                ] } },
                { "type": "animated_gif", "video_info": { "variants": [mp4(0, "gif")] } },
                { "type": "photo", "media_url_https": "photo" },
            ],
        }))
        .unwrap();
        assert_eq!(tweet.post.text, "Regardez & ça");
        let expected = [(Kind::Video, "moyen"), (Kind::Loop, "gif"), (Kind::Image, "photo")];
        assert_eq!(tweet.media, expected.map(|(kind, url)| (kind, url.to_owned())));
        assert!(from_syndication(&json!({ "__typename": "TweetTombstone" })).is_none());
    }

    #[test]
    fn fxtwitter_reprend_le_media_du_tweet_cite() {
        let tweet = from_fxtwitter(&json!({
            "text": "lol", "author": { "name": "Bob", "screen_name": "bob" },
            "quote": { "media": { "videos": [{ "type": "video", "url": "v" }] } },
        }))
        .unwrap();
        assert_eq!(tweet.media, [(Kind::Video, "v".to_owned())]);
        assert!(from_fxtwitter(&Value::Null).is_none());
    }

    #[test]
    fn instagram_lit_la_video_l_auteur_et_la_legende() {
        let host = "https://www.oginstagram.com";
        let photo = r#"<meta property="og:title" content="Bob &amp; Co (@bob.b)">
            <meta property="og:description" content="🖼️ 1 / 3  ❤️ 1,2  💬 3

C&#39;est &quot;drôle&quot;"><meta property="og:image" content="https://www.oginstagram.com/offload/x/1?thumbnail=1">"#;
        let video = format!(r#"{photo}<meta property="og:video" content="{host}/offload/x/1?v=2&amp;sig=a">"#);
        let (kind, url, post) = from_og_page(&video, host).unwrap();
        assert_eq!((kind, url.as_str()), (Kind::Video, "https://www.oginstagram.com/offload/x/1?v=2&sig=a"));
        assert_eq!((post.name.as_str(), post.handle.as_str(), post.text.as_str()), ("Bob & Co", "bob.b", "C'est \"drôle\""));
        assert_eq!(from_og_page(photo, host).unwrap().0, Kind::Image);
        assert!(from_og_page(r#""og:image" content="https://pirate.example/i.png""#, host).is_none());
        assert!(from_og_page(r#""og:image" content="https://www.oginstagram.com.pirate.example/i.png""#, host).is_none());
    }
}
