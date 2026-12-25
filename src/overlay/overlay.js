'use strict';

const LOAD_TIMEOUT_MS = 20_000;
const STALL_TIMEOUT_MS = 15_000;
// Un direct ou un film de deux heures ne doit pas squatter l'écran.
const EMBED_MAX_SECONDS = 600;
const READING_CHARS_PER_SECOND = 18;
const READING_MAX_SECONDS = 30;
const SOUND_SHAPE = [16, 5];
const FONT_SIZES = [15, 14, 13, 12];

const $ = (id) => document.getElementById(id);
const card = $('card');
const header = $('header');
const holder = $('media');

let settings = { corner: 'bottom-right', volume: 50, showCaption: true, imageSeconds: 6, maxVideoSeconds: 0 };
// { item, element, player, width, height, timers, progress }
// `progress` renvoie l'avancement entre 0 et 1.
let playback = null;

function stop() {
  if (!playback) return;
  for (const timer of playback.timers) clearTimeout(timer);
  const { element, player } = playback;
  playback = null;
  player?.destroy();
  if (element instanceof HTMLVideoElement) {
    element.pause();
    element.removeAttribute('src');
    element.load();
  }
  holder.replaceChildren();
  card.hidden = true;
  hover(null);
}

/* ---------- Mise en page ---------- */

function showImage(img, url) {
  img.hidden = !url;
  if (url) img.src = url;
  else img.removeAttribute('src');
}
for (const id of ['avatar', 'tweet-avatar']) $(id).addEventListener('error', (e) => (e.target.hidden = true));

function fillHeader({ author, avatar, text, tweet }) {
  $('author').textContent = author;
  showImage($('avatar'), avatar);
  $('text').textContent = text ?? '';
  $('text').hidden = !text;
  $('tweet').hidden = !tweet;
  if (!tweet) return;
  $('tweet-name').textContent = tweet.name;
  $('tweet-handle').textContent = tweet.handle && `@${tweet.handle}`;
  showImage($('tweet-avatar'), tweet.avatar);
  $('tweet-text').textContent = tweet.text;
  $('tweet-text').hidden = !tweet.text;
}

/**
 * Le média garde la taille choisie et le texte s'étend au-dessus. S'il manque
 * de la place, on élargit la carte, puis on réduit le texte, puis le média ; en
 * dernier recours le texte défile avec la lecture. Il n'est jamais coupé.
 */
function layout() {
  if (!playback?.width) return;
  const { item, width, height } = playback;
  const isText = item.kind === 'text';
  header.hidden = !settings.showCaption && !isText;
  holder.hidden = isText;
  header.style.height = '';

  const box = Math.min(innerWidth, innerHeight);
  const footer = $('footer').offsetHeight;
  const room = innerHeight - footer;
  const fitMedia = (maxHeight) => {
    const scale = Math.min(box / width, maxHeight / height);
    const size = [Math.floor(width * scale), isText ? 0 : Math.floor(height * scale)];
    holder.style.width = `${size[0]}px`;
    holder.style.height = `${size[1]}px`;
    return size;
  };
  const headerHeight = () => (header.hidden ? 0 : Math.ceil(header.getBoundingClientRect().height));

  document.body.style.fontSize = `${FONT_SIZES[0]}px`;
  let [mediaWidth, mediaHeight] = fitMedia(Math.min(box, room));
  card.style.width = `${isText ? box : mediaWidth}px`;
  // Une vidéo verticale est étroite : un texte un peu long y prendrait trop de lignes.
  if (headerHeight() > mediaHeight * 0.3) card.style.width = `${box}px`;
  for (const size of FONT_SIZES.slice(1)) {
    if (headerHeight() + mediaHeight <= room) break;
    document.body.style.fontSize = `${size}px`;
  }
  if (headerHeight() + mediaHeight > room) {
    [, mediaHeight] = fitMedia(Math.max(room - headerHeight(), mediaHeight * 0.5));
    if (headerHeight() + mediaHeight > room) header.style.height = `${room - mediaHeight}px`;
  }
}

setInterval(() => {
  if (!playback) return;
  const done = Math.min(Math.max(playback.progress?.() || 0, 0), 1);
  $('progress').style.transform = `scaleX(${done})`;
  const hidden = header.scrollHeight - header.clientHeight;
  // Un temps d'arrêt au début et à la fin, pour lire le premier et le dernier écran.
  if (hidden > 0) header.scrollTop = hidden * Math.min(Math.max((done - 0.15) / 0.7, 0), 1);
}, 50);

function open(current) {
  playback = current;
  $('progress').style.transform = 'scaleX(0)';
  fillHeader(current.item);
  header.scrollTop = 0;
  card.classList.add('loading');
  card.hidden = false;
  holder.replaceChildren(...(current.element ? [current.element] : []));
}

/** Avancement d'un média affiché pendant une durée fixe à partir de maintenant. */
function countdown(seconds) {
  const start = performance.now();
  return () => (performance.now() - start) / (seconds * 1000);
}

/* ---------- Survol ---------- */

let clickable = false;

/** Montre le bouton sous la souris ; la fenêtre ne prend les clics que sur lui. */
function hover(point) {
  const over = (element) => {
    if (!point || !playback) return false;
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return point.x >= left && point.x < right && point.y >= top && point.y < bottom;
  };
  const visible = over(card) && !card.classList.contains('loading');
  const onButton = visible && over($('skip'));
  card.classList.toggle('hover', visible);
  $('skip').classList.toggle('hover', onButton);
  if (onButton === clickable) return;
  clickable = onButton;
  livechat.setClickable(clickable);
}

$('skip').addEventListener('click', () => playback && livechat.done(playback.item.id));

/* ---------- Lecture ---------- */

function play(item) {
  stop();
  if (item.kind === 'text') playText(item);
  else if (item.kind === 'embed') playEmbed(item);
  else playFile(item);
}

function playText(item) {
  const length = (item.text?.length ?? 0) + (item.tweet?.text.length ?? 0);
  const seconds = Math.max(settings.imageSeconds, Math.min(length / READING_CHARS_PER_SECOND, READING_MAX_SECONDS));
  open({ item, width: 1, height: 1, timers: new Set(), progress: countdown(seconds) });
  card.classList.remove('loading');
  layout();
  const current = playback;
  current.timers.add(setTimeout(() => playback === current && livechat.done(item.id), seconds * 1000));
}

/** Lecteur officiel de YouTube ou TikTok, piloté par messages. */
function playEmbed(item) {
  const element = document.createElement('iframe');
  element.allow = 'autoplay; encrypted-media';
  const [width, height] = item.vertical ? [9, 16] : [16, 9];
  const current = { item, element, width, height, timers: new Set() };

  const finish = () => playback === current && livechat.done(item.id);
  const after = (ms) => {
    const timer = setTimeout(finish, ms);
    current.timers.add(timer);
    return timer;
  };

  let limit = null;
  let stallTimer = after(LOAD_TIMEOUT_MS);
  let start = null;
  let duration = 0;
  current.player = createEmbedPlayer(item.site, element, {
    volume: () => settings.volume,
    ready: () => card.classList.remove('loading'),
    playing: () => {
      clearTimeout(stallTimer);
      if (limit) return;
      limit = item.photo ? settings.imageSeconds : settings.maxVideoSeconds || EMBED_MAX_SECONDS;
      after(limit * 1000);
      if (item.photo) current.progress = countdown(limit);
    },
    time: (now, total) => {
      if (total) duration = total;
      if (!limit || item.photo || !duration || now === undefined) return;
      start ??= now;
      const done = (now - start) / Math.min(duration - start, limit);
      current.progress = () => done;
    },
    buffering: () => {
      clearTimeout(stallTimer);
      stallTimer = after(STALL_TIMEOUT_MS);
    },
    ended: finish,
    failed: finish,
  });

  element.src = item.sources[0];
  open(current);
  layout();
}

/** Un son n'a pas d'image : son nom prend la place du média. */
function showName(item, element) {
  const name = document.createElement('p');
  name.className = 'sound';
  name.textContent = item.name || 'Son';
  element.hidden = true;
  holder.append(name);
}

function playFile(item) {
  const isVideo = item.kind !== 'image';
  const element = document.createElement(isVideo ? 'video' : 'img');
  const current = { item, element, timers: new Set() };

  const active = () => playback === current;
  const after = (ms, action) => {
    const timer = setTimeout(() => active() && action(), ms);
    current.timers.add(timer);
    return timer;
  };
  const finish = () => active() && livechat.done(item.id);

  let sourceIndex = -1;
  let loadTimer;
  const nextSource = () => {
    if (!active()) return;
    clearTimeout(loadTimer);
    sourceIndex += 1;
    if (sourceIndex >= item.sources.length) return finish();
    loadTimer = after(LOAD_TIMEOUT_MS, nextSource);
    element.src = item.sources[sourceIndex];
  };

  const reveal = (width, height) => {
    if (!active()) return;
    clearTimeout(loadTimer);
    current.width = width;
    current.height = height;
    card.classList.remove('loading');
    layout();
    if (item.kind !== 'video') {
      current.progress = countdown(settings.imageSeconds);
      after(settings.imageSeconds * 1000, finish);
      return;
    }
    const limit = settings.maxVideoSeconds || Infinity;
    current.progress = () => element.currentTime / Math.min(element.duration || Infinity, limit);
    if (settings.maxVideoSeconds) after(limit * 1000, finish);
  };

  element.addEventListener('error', nextSource);
  if (isVideo) {
    element.autoplay = true;
    element.loop = item.kind === 'loop';
    element.muted = item.kind === 'loop';
    element.volume = settings.volume / 100;
    element.addEventListener(
      'loadeddata',
      () => {
        if (element.videoWidth) return reveal(element.videoWidth, element.videoHeight);
        showName(item, element);
        reveal(...SOUND_SHAPE);
      },
      { once: true },
    );
    element.addEventListener('ended', finish);
    // Réseau coupé en pleine lecture : on ne reste pas bloqué sur une image figée.
    let stallTimer;
    element.addEventListener('waiting', () => {
      clearTimeout(stallTimer);
      stallTimer = after(STALL_TIMEOUT_MS, finish);
    });
    element.addEventListener('playing', () => clearTimeout(stallTimer));
  } else {
    element.alt = '';
    element.addEventListener('load', () => reveal(element.naturalWidth || 1, element.naturalHeight || 1), { once: true });
  }

  open(current);
  nextSource();
}

/* ---------- Messages du processus principal ---------- */

livechat.on('settings', (next) => {
  settings = next;
  document.body.dataset.corner = settings.corner;
  if (playback?.element instanceof HTMLVideoElement) playback.element.volume = settings.volume / 100;
  playback?.player?.setVolume(settings.volume);
  layout();
});
livechat.on('play', play);
livechat.on('stop', stop);
livechat.on('preview', (visible) => {
  $('preview').hidden = !visible;
});
livechat.on('waiting', (count) => {
  $('waiting').textContent = count ? `${count} en attente` : '';
});
livechat.on('cursor', hover);
addEventListener('resize', layout);
