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
// `progress` renvoie les secondes écoulées et la durée totale.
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
  reportCard();
}

/* ---------- Mise en page ---------- */

function showImage(img, url) {
  img.hidden = !url;
  if (url) img.src = url;
  else img.removeAttribute('src');
}
for (const id of ['avatar', 'tweet-avatar']) $(id).addEventListener('error', (e) => (e.target.hidden = true));

function fillHeader({ author, avatar, origin, text, tweet }) {
  $('author').textContent = author;
  $('origin').textContent = origin ?? '';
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
  reportCard();
}

/** 83 secondes donnent « 1:23 ». */
function clock(seconds) {
  const whole = Math.max(Math.round(seconds), 0);
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
  const parts = hours ? [hours, String(minutes).padStart(2, '0')] : [minutes];
  return [...parts, String(whole % 60).padStart(2, '0')].join(':');
}

setInterval(() => {
  if (!playback) return;
  const [elapsed, total] = playback.progress?.() ?? [0, 0];
  const done = Math.min(Math.max(elapsed / total || 0, 0), 1);
  const left = total > 0 && Number.isFinite(total) ? `-${clock(total - elapsed)}` : '';
  if ($('left').textContent !== left) $('left').textContent = left;
  $('progress').style.transform = `scaleX(${done})`;
  const hidden = header.scrollHeight - header.clientHeight;
  // Un temps d'arrêt au début et à la fin, pour lire le premier et le dernier écran.
  if (hidden > 0) header.scrollTop = hidden * Math.min(Math.max((done - 0.15) / 0.7, 0), 1);
}, 50);

function open(current) {
  playback = current;
  $('progress').style.transform = 'scaleX(0)';
  $('left').textContent = '';
  fillHeader(current.item);
  header.scrollTop = 0;
  card.classList.add('loading');
  card.hidden = false;
  holder.replaceChildren(...(current.element ? [current.element] : []));
}

/** Avancement d'un média affiché pendant une durée fixe à partir de maintenant. */
function countdown(seconds) {
  const start = performance.now();
  return () => [(performance.now() - start) / 1000, seconds];
}

/** Dit à l'appli, qui suit la souris, où sont la carte et le bouton « Passer ». */
function reportCard() {
  const shown = playback && !card.classList.contains('loading');
  const place = (element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  livechat.card(shown ? { card: place(card), button: place($('skip')) } : null);
}

// La fenêtre se cache souvent avant qu'on relâche la souris. La page croit alors
// le bouton toujours enfoncé et n'annonce plus d'appui : on écoute aussi la fin.
for (const event of ['pointerdown', 'mousedown', 'click']) {
  $('skip').addEventListener(event, () => playback && livechat.done(playback.item.id));
}

/* ---------- Lecture ---------- */

function play(item) {
  stop();
  if (item.kind === 'text') playText(item);
  else if (item.kind === 'embed') playEmbed(item, item.player);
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
function playEmbed(item, { site, url, vertical, photo }) {
  const element = document.createElement('iframe');
  element.allow = 'autoplay; encrypted-media';
  const [width, height] = vertical ? [9, 16] : [16, 9];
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
  current.player = createEmbedPlayer(site, element, {
    volume: () => settings.volume,
    ready: () => {
      card.classList.remove('loading');
      reportCard();
    },
    playing: () => {
      clearTimeout(stallTimer);
      if (limit) return;
      limit = photo ? settings.imageSeconds : settings.maxVideoSeconds || EMBED_MAX_SECONDS;
      after(limit * 1000);
      if (photo) current.progress = countdown(limit);
    },
    time: (now, total) => {
      if (total) duration = total;
      if (!limit || photo || !duration || now === undefined) return;
      start ??= now;
      const progress = [now - start, Math.min(duration - start, limit)];
      current.progress = () => progress;
    },
    buffering: () => {
      clearTimeout(stallTimer);
      stallTimer = after(STALL_TIMEOUT_MS);
    },
    ended: finish,
    failed: finish,
  });

  element.src = url;
  open(current);
  layout();
}

/** La vidéo de test vient de l'appli ; sous Linux, une vidéo ne peut pas la lire directement. */
async function setSource(element, url) {
  if (/^https?:/.test(url)) {
    element.src = url;
    return;
  }
  const file = await (await fetch(url)).blob();
  element.src = URL.createObjectURL(file);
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
    if (sourceIndex >= item.sources.length) {
      if (!item.player) return finish();
      stop();
      return playEmbed(item, item.player);
    }
    loadTimer = after(LOAD_TIMEOUT_MS, nextSource);
    setSource(element, item.sources[sourceIndex]);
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
    current.progress = () => [element.currentTime, Math.min(element.duration || Infinity, limit)];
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
const NOTICES = {
  paused: ['M4 2h3v12H4zM9 2h3v12H9z', 'LiveChat en pause'],
  resumed: ['M4 2l10 6-10 6z', 'LiveChat reprend'],
};
livechat.on('banner', (banner) => {
  $('preview').hidden = banner !== 'place';
  const notice = NOTICES[banner];
  $('notice').hidden = !notice;
  if (!notice) return;
  $('notice-icon').setAttribute('d', notice[0]);
  $('notice').querySelector('span').textContent = notice[1];
});
livechat.on('viewers', (count) => {
  $('viewers').hidden = !count;
  $('viewers').querySelector('b').textContent = count ?? '';
});
livechat.on('waiting', (count) => {
  $('waiting').textContent = count ? `${count} en attente` : '';
});
livechat.on('hover', (over) => {
  card.classList.toggle('hover', over.card);
  $('skip').classList.toggle('hover', over.button);
});
addEventListener('resize', layout);
livechat.overlayReady();
