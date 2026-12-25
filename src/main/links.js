'use strict';

const TWITTER = /(^|\.)(twitter|x|fxtwitter|vxtwitter|fixupx|fixvx|twittpr)\.com$/;
const YOUTUBE = /(^|\.)(youtube|youtube-nocookie)\.com$|^youtu\.be$/;
const TIKTOK = /(^|\.)(tiktok|vxtiktok|tnktok)\.com$/;
const INSTAGRAM = /(^|\.)([a-z]{2})?instagram\.com$/;

const TIMEOUT_MS = 8000;
const MAX_BITRATE = 5_000_000;

const HOSTS = {
  tweet: 'https://cdn.syndication.twimg.com',
  tweetBackup: 'https://api.fxtwitter.com',
  youtube: 'https://www.youtube-nocookie.com',
  tiktok: 'https://www.tiktok.com',
  tiktokShort: 'https://vm.tiktok.com',
  tiktokFile: 'https://offload.tnktok.com',
  instagram: 'https://www.oginstagram.com',
};

function startSeconds(value) {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value ?? '');
  if (!match) return 0;
  const [, h = 0, m = 0, s = 0] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

/** Reconnaît un lien Twitter, YouTube, TikTok ou Instagram ; `null` pour tout le reste. */
function parseLink(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  if (TWITTER.test(host)) {
    const id = /\/status(?:es)?\/(\d{1,20})/.exec(path)?.[1];
    return id ? { site: 'twitter', id } : null;
  }
  if (YOUTUBE.test(host)) {
    const id = host === 'youtu.be' ? path.slice(1) : (/^\/(?:shorts|live|embed)\/([^/]+)/.exec(path)?.[1] ?? url.searchParams.get('v'));
    if (!/^[\w-]{11}$/.test(id ?? '')) return null;
    return {
      site: 'youtube',
      id,
      vertical: path.startsWith('/shorts/'),
      start: startSeconds(url.searchParams.get('t') ?? url.searchParams.get('start')),
    };
  }
  if (TIKTOK.test(host)) {
    const post = /\/(video|photo)\/(\d{5,25})/.exec(path);
    if (post) return { site: 'tiktok', id: post[2], photo: post[1] === 'photo' };
    const short = (/^(?:vm|vt)\./.test(host) ? /^\/(\w+)/ : /^\/t\/(\w+)/).exec(path)?.[1];
    return short ? { site: 'tiktok', id: short, short: true } : null;
  }
  if (INSTAGRAM.test(host)) {
    const id = /^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]{5,40})/.exec(path)?.[1];
    return id ? { site: 'instagram', id } : null;
  }
  return null;
}

/** Liens pris en charge dans un message. `<lien>` est ignoré, comme les aperçus de Discord. */
function findLinks(text) {
  const links = new Map();
  for (const [raw] of (text ?? '').replace(/<https?:[^>]*>/g, ' ').matchAll(/https?:\/\/[^\s<>|)\]]+/g)) {
    const link = parseLink(raw);
    if (link) links.set(`${link.site}:${link.id}`, link);
  }
  return [...links.values()];
}

/* ---------- Twitter ---------- */

/** Meilleure version MP4 sans dépasser un débit raisonnable pour un coin d'écran. */
function pickVariant(variants) {
  const mp4 = (variants ?? [])
    .filter((v) => (v.content_type ?? v.type) === 'video/mp4' && (v.url ?? v.src))
    .sort((a, b) => (a.bitrate ?? 0) - (b.bitrate ?? 0));
  const best = mp4.filter((v) => (v.bitrate ?? 0) <= MAX_BITRATE).at(-1) ?? mp4[0];
  return best?.url ?? best?.src;
}

function decodeEntities(text) {
  return text
    .replace(/&#(x?)([\da-f]{1,6});/gi, (raw, hex, code) => {
      const point = parseInt(code, hex ? 16 : 10);
      return point <= 0x10ffff ? String.fromCodePoint(point) : raw;
    })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

function cleanTweet(text) {
  return decodeEntities((text ?? '').replace(/https?:\/\/\S+/g, ''))
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function fromSyndication(tweet) {
  if (tweet?.__typename !== 'Tweet') return null;
  const media = tweet.mediaDetails?.length ? tweet.mediaDetails : (tweet.quoted_tweet?.mediaDetails ?? []);
  return {
    // Le widget coupe les très longs tweets.
    truncated: Boolean(tweet.note_tweet),
    tweet: {
      name: tweet.user?.name ?? '',
      handle: tweet.user?.screen_name ?? '',
      avatar: tweet.user?.profile_image_url_https ?? null,
      text: cleanTweet(tweet.text),
    },
    media: media.map((m) =>
      m.type === 'photo'
        ? { kind: 'image', url: m.media_url_https }
        : { kind: m.type === 'animated_gif' ? 'loop' : 'video', url: pickVariant(m.video_info?.variants) },
    ),
  };
}

function fromFxTwitter({ tweet } = {}) {
  if (!tweet) return null;
  const media = tweet.media ?? tweet.quote?.media ?? {};
  return {
    truncated: false,
    tweet: {
      name: tweet.author?.name ?? '',
      handle: tweet.author?.screen_name ?? '',
      avatar: tweet.author?.avatar_url ?? null,
      text: cleanTweet(tweet.text),
    },
    media: [
      ...(media.videos ?? []).map((v) => ({ kind: v.type === 'gif' ? 'loop' : 'video', url: v.url })),
      ...(media.photos ?? []).map((p) => ({ kind: 'image', url: p.url })),
    ],
  };
}

async function getJson(fetch, url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function resolveTweet({ id }, fetch, hosts) {
  // Même calcul que le widget officiel de Twitter.
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const attempts = [
    async () => fromSyndication(await getJson(fetch, `${hosts.tweet}/tweet-result?id=${id}&lang=fr&token=${token}`)),
    // Twitter ne donne pas les tweets « sensibles » à son widget : FxTwitter, si.
    async () => fromFxTwitter(await getJson(fetch, `${hosts.tweetBackup}/i/status/${id}`)),
  ];
  let found = null;
  for (const attempt of attempts) {
    try {
      found = (await attempt()) ?? found;
      if (found && !found.truncated) break;
    } catch (error) {
      console.error(`Tweet ${id} :`, error.message);
    }
  }
  if (!found) return [];
  const { tweet } = found;
  const media = found.media.filter((m) => m.url).map((m) => ({ kind: m.kind, sources: [m.url], tweet }));
  return media.length || !tweet.text ? media : [{ kind: 'text', sources: [], tweet }];
}

/* ---------- TikTok ---------- */

/** Suit un lien court sans jamais sortir de TikTok. */
async function expandTikTok({ id }, fetch, hosts) {
  let url = `${hosts.tiktokShort}/${id}`;
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const next = response.headers.get('location');
    if (!next) return null;
    url = new URL(next, url).href;
    const link = parseLink(url);
    if (link?.site === 'tiktok' && !link.short) return link;
    if (!TIKTOK.test(new URL(url).hostname)) return null;
  }
  return null;
}

/* ---------- Instagram ---------- */

/**
 * Le lecteur officiel d'Instagram refuse de lire les Reels hors du site : on
 * passe par OGInstagram, qui donne la vidéo dans les balises de sa page.
 */
async function resolveInstagram({ id }, fetch, hosts) {
  const response = await fetch(`${hosts.instagram}/p/${id}/`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const page = await response.text();
  const tag = (name) => decodeEntities(new RegExp(`"og:${name}"[^>]*content="([^"]*)`).exec(page)?.[1] ?? '');

  const [kind, url] = tag('video') ? ['video', tag('video')] : ['image', tag('image')];
  if (!url.startsWith(`${hosts.instagram}/`)) throw new Error('média introuvable');
  const [, name, handle] = /^(.*?) ?\(@([\w.]+)\)/s.exec(tag('title')) ?? [null, tag('title'), ''];
  // La description commence par une ligne de compteurs (j'aime, commentaires).
  const text = tag('description').replace(/^[^\n]*(?:❤️|💬)[^\n]*(?:\n+|$)/, '').trim();
  return [{ kind, sources: [url], tweet: { name, handle, avatar: null, text } }];
}

/* ---------- Résolution ---------- */

/**
 * Transforme un lien en médias prêts à jouer. Ne lève jamais d'erreur.
 * `getPage` sert pour Twitter et Instagram ; les liens courts gardent le `fetch` de Node,
 * car celui d'Electron ne sait pas s'arrêter sur une redirection.
 */
async function resolveLink(link, { fetch = globalThis.fetch, getPage = fetch, hosts = HOSTS } = {}) {
  try {
    if (link.site === 'twitter') return await resolveTweet(link, getPage, hosts);
    if (link.site === 'youtube') {
      const query = new URLSearchParams({
        enablejsapi: 1, controls: 0, rel: 0, playsinline: 1, iv_load_policy: 3, disablekb: 1, fs: 0,
        ...(link.start && { start: link.start }),
      });
      return [{
        kind: 'embed', site: 'youtube', vertical: link.vertical, sources: [`${hosts.youtube}/embed/${link.id}?${query}`],
      }];
    }
    if (link.site === 'instagram') return await resolveInstagram(link, getPage, hosts);
    const post = link.short ? await expandTikTok(link, fetch, hosts) : link;
    if (!post) return [];
    // Sans `autoplay`, le lecteur attend un vrai clic. Il démarre muet.
    const query = new URLSearchParams({ controls: 0, rel: 0, autoplay: 1 });
    const player = {
      kind: 'embed', site: 'tiktok', vertical: true, photo: post.photo, sources: [`${hosts.tiktok}/player/v1/${post.id}?${query}`],
    };
    if (post.photo) return [player];
    // Le lecteur officiel échoue souvent : on prend d'abord le fichier chez fxTikTok.
    return [{ kind: 'video', sources: [`${hosts.tiktokFile}/generate/video/${post.id}`], backup: player }];
  } catch (error) {
    console.error(`Lien ${link.site} ${link.id} :`, error.message);
    return [];
  }
}

module.exports = { HOSTS, parseLink, findLinks, resolveLink };
