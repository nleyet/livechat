'use strict';

const { findLinks, parseLink } = require('./links');

const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv|mkv)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|avif|bmp|gif)$/i;

// Hôtes que l'on accepte de contacter directement. Pour tout le reste, on ne
// passe que par le proxy de Discord : sinon n'importe quel lien posté dans le
// salon révélerait l'adresse IP de tout le monde à un site inconnu.
const DIRECT_HOSTS = [
  'cdn.discordapp.com',
  'media.discordapp.net',
  'tenor.com',
  'giphy.com',
  'klipy.com',
];

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isDirectHost(value) {
  const url = parseUrl(value);
  if (!url || url.protocol !== 'https:') return false;
  return DIRECT_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
}

/** Un son se lit comme une vidéo sans image : la fenêtre affiche alors son nom. */
function kindOfAttachment({ contentType, name }) {
  const type = (contentType || '').toLowerCase();
  if (/^(video|audio)\//.test(type)) return 'video';
  if (type.startsWith('image/')) return type.startsWith('image/svg') ? null : 'image';
  if (type) return null;
  if (VIDEO_EXT.test(name || '') || AUDIO_EXT.test(name || '')) return 'video';
  if (IMAGE_EXT.test(name || '')) return 'image';
  return null;
}

/** Discord remplace les espaces et les accents dans `name`, mais garde le vrai titre à part. */
function displayName({ title, name }) {
  if (!title) return name ?? '';
  const extension = /\.\w+$/.exec(name ?? '')?.[0] ?? '';
  return title.toLowerCase().endsWith(extension.toLowerCase()) ? title : title + extension;
}

function embedSources(media) {
  if (!media) return [];
  const sources = [];
  if (media.proxyURL) sources.push(media.proxyURL);
  if (media.url && isDirectHost(media.url)) sources.push(media.url);
  return [...new Set(sources)];
}

function fromEmbed(embed) {
  const type = embed.data?.type;
  // Un lecteur web (Vimeo, Dailymotion…) n'a pas de version proxy : aucune
  // source exploitable, donc rien n'est renvoyé.
  const video = embedSources(embed.video);
  if (video.length) return { kind: type === 'gifv' ? 'loop' : 'video', sources: video };
  if (type === 'image') {
    const image = embedSources(embed.image || embed.thumbnail);
    if (image.length) return { kind: 'image', sources: image };
  }
  return null;
}

function captionOf(message) {
  return (message.cleanContent || '')
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Liste les médias affichables d'un message Discord, dans l'ordre.
 * `key` est stable entre la création du message et ses mises à jour, car
 * Discord ajoute souvent les aperçus de liens après coup.
 * Un lien Twitter, YouTube, TikTok ou Instagram donne `{ link }`, à passer à `resolveLink`.
 * Un message sans média donne un seul élément `text` ; `mayEmbed` prévient que
 * Discord peut encore y ajouter l'aperçu d'un lien.
 */
function extractMedia(message) {
  const base = {
    messageId: message.id,
    author: message.member?.displayName || message.author?.displayName || '',
    avatar: (message.member ?? message.author)?.displayAvatarURL?.({ extension: 'png', size: 128 }) ?? null,
    text: captionOf(message),
  };
  const items = [];

  for (const file of message.attachments?.values() ?? []) {
    const kind = kindOfAttachment(file);
    if (kind) items.push({ ...base, key: `${message.id}:a:${file.id}`, kind, sources: [file.url], name: displayName(file) });
  }
  for (const link of findLinks(message.content)) {
    items.push({ ...base, key: `${message.id}:l:${link.site}:${link.id}`, link });
  }
  for (const embed of message.embeds ?? []) {
    if (parseLink(embed.url)) continue; // déjà traité comme lien
    const found = fromEmbed(embed);
    if (found) items.push({ ...base, key: `${message.id}:e:${embed.url || found.sources[0]}`, ...found });
  }
  if (!items.length && base.text) {
    items.push({ ...base, key: `${message.id}:t`, kind: 'text', sources: [], mayEmbed: /https?:\/\//.test(message.content) });
  }
  return items;
}

module.exports = { extractMedia };
