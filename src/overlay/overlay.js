'use strict';

const LOAD_TIMEOUT_MS = 20_000;
const STALL_TIMEOUT_MS = 15_000;
// Un direct ou un film de deux heures ne doit pas squatter l'écran.
const EMBED_MAX_SECONDS = 600;

const card = document.getElementById('card');
const holder = document.getElementById('media');
const caption = document.getElementById('caption');
const author = document.getElementById('author');
const text = document.getElementById('text');
const preview = document.getElementById('preview');

let settings = { corner: 'bottom-right', volume: 50, showCaption: true, imageSeconds: 6, maxVideoSeconds: 0 };
let playback = null; // { item, element, player, width, height, timers }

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
}

/** Fait tenir le média (et sa légende) dans la fenêtre en gardant ses proportions. */
function layout() {
  if (!playback?.width) return;
  const { item, width, height } = playback;
  author.textContent = item.author;
  text.textContent = item.text;
  caption.hidden = !settings.showCaption || !(item.author || item.text);

  const fit = (maxHeight) => {
    const scale = Math.min(innerWidth / width, maxHeight / height);
    card.style.width = `${Math.floor(width * scale)}px`;
    holder.style.height = `${Math.floor(height * scale)}px`;
  };
  fit(innerHeight);
  // Rétrécir le média peut faire passer la légende sur une ligne de plus.
  for (let i = 0; i < 3 && !caption.hidden; i++) {
    const available = innerHeight - Math.ceil(caption.getBoundingClientRect().height);
    if (holder.offsetHeight <= available) break;
    fit(available);
  }
}

function play(item) {
  stop();
  if (item.kind === 'embed') playEmbed(item);
  else playFile(item);
}

/** Lecteur officiel de YouTube ou TikTok, piloté par messages. */
function playEmbed(item) {
  const element = document.createElement('iframe');
  element.allow = 'autoplay; encrypted-media';
  const [width, height] = item.vertical ? [9, 16] : [16, 9];
  const current = { item, element, width, height, timers: new Set() };
  playback = current;

  const finish = () => playback === current && livechat.done(item.id);
  const after = (ms) => {
    const timer = setTimeout(finish, ms);
    current.timers.add(timer);
    return timer;
  };

  let limited = false;
  let stallTimer = after(LOAD_TIMEOUT_MS);
  current.player = createEmbedPlayer(item.site, element, {
    volume: () => settings.volume,
    ready: () => card.classList.remove('loading'),
    playing: () => {
      clearTimeout(stallTimer);
      if (limited) return;
      limited = true;
      after((item.photo ? settings.imageSeconds : settings.maxVideoSeconds || EMBED_MAX_SECONDS) * 1000);
    },
    buffering: () => {
      clearTimeout(stallTimer);
      stallTimer = after(STALL_TIMEOUT_MS);
    },
    ended: finish,
    failed: finish,
  });

  card.classList.add('loading');
  card.hidden = false;
  element.src = item.sources[0];
  holder.replaceChildren(element);
  layout();
}

function playFile(item) {
  const isVideo = item.kind !== 'image';
  const element = document.createElement(isVideo ? 'video' : 'img');
  const current = { item, element, timers: new Set() };
  playback = current;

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
    if (item.kind !== 'video') after(settings.imageSeconds * 1000, finish);
    else if (settings.maxVideoSeconds) after(settings.maxVideoSeconds * 1000, finish);
  };

  element.addEventListener('error', nextSource);
  if (isVideo) {
    element.autoplay = true;
    element.loop = item.kind === 'loop';
    element.muted = item.kind === 'loop';
    element.volume = settings.volume / 100;
    element.addEventListener(
      'loadeddata',
      // Un fichier « vidéo » sans image (son seul) garde un cadre 16:9.
      () => reveal(element.videoWidth || 16, element.videoHeight || 9),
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

  card.classList.add('loading');
  card.hidden = false;
  holder.replaceChildren(element);
  nextSource();
}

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
  preview.hidden = !visible;
});
addEventListener('resize', layout);
