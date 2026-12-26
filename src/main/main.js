'use strict';

const path = require('node:path');
const {
  app, BrowserWindow, Menu, Tray, clipboard, globalShortcut, ipcMain, nativeImage, net, safeStorage, screen, shell,
} = require('electron');
const { Config, encodeInvite, decodeInvite } = require('./config');
const { Bot } = require('./bot');
const { PlayQueue } = require('./queue');
const { overlayBounds } = require('./placement');
const { HOSTS, resolveLink } = require('./links');
const { Updater } = require('./updater');

const ASSETS = path.join(__dirname, '..', 'assets');
const SKIP_SHORTCUT = 'Control+Alt+F10';
const DEVELOPER_PORTAL = 'https://discord.com/developers/applications';
const PREVIEW_MS = 1500;
const CURSOR_MS = 80;
const SKIP_BUTTON = { width: 84, height: 34 };
const SKIP_BUTTON_MARGIN = 8;
// Le temps que Discord ajoute l'aperçu d'un lien à un message.
const EMBED_WAIT_MS = 3000;
// Voir le salon + lire l'historique : le bot n'a besoin de rien d'autre.
const BOT_PERMISSIONS = String((1n << 10n) | (1n << 16n));

// Les tests remplacent Discord par un faux serveur local.
const testApi = app.isPackaged ? null : process.env.LIVECHAT_TEST_API;
const testLinks = app.isPackaged ? null : process.env.LIVECHAT_TEST_LINKS;
const linkHosts = testLinks ? Object.fromEntries(Object.keys(HOSTS).map((k) => [k, `${testLinks}/${k}`])) : HOSTS;
if (!app.isPackaged && process.env.LIVECHAT_USER_DATA) app.setPath('userData', process.env.LIVECHAT_USER_DATA);

let config;
let bot;
let updater = null;
let tray;
let overlay = null;
let overlayReady = false;
let settings = null;
let skipButton = null;
let card = null; // place de la carte dans la fenêtre des médias
let previewTimer = null;
let cursorTimer = null;
let quitting = false;

const queue = new PlayQueue({ play: showItem, idle: hideOverlay, waiting: sendWaiting });

/* ---------- Fenêtre affichée par-dessus le reste ---------- */

function currentDisplay() {
  return screen.getAllDisplays().find((d) => d.id === config.values.displayId) ?? screen.getPrimaryDisplay();
}

function createOverlay() {
  overlayReady = false;
  overlay = new BrowserWindow({
    ...overlayBounds(currentDisplay().workArea, config.values),
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: 'LiveChat',
    webPreferences: {
      preload: path.join(__dirname, '..', 'overlay', 'preload.js'),
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  // Les clics traversent la fenêtre : elle ne gêne ni un jeu ni le bureau.
  overlay.setIgnoreMouseEvents(true);
  lockNavigation(overlay);
  identifyToPlayers(overlay.webContents.session);
  overlay.loadFile(path.join(__dirname, '..', 'overlay', 'overlay.html'));
  overlay.webContents.on('did-finish-load', () => {
    overlayReady = true;
    sendOverlaySettings();
    if (queue.current) {
      showItem(queue.current);
      sendWaiting();
    }
  });
  overlay.webContents.on('render-process-gone', () => {
    stopWatchingCursor();
    card = null;
    overlay.destroy();
    if (quitting) return;
    createOverlay();
    queue.skip();
  });
}

function raiseOverlay() {
  overlay.setBounds(overlayBounds(currentDisplay().workArea, config.values));
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.showInactive();
  overlay.moveTop();
}

function sendOverlaySettings() {
  const { corner, volume, showCaption, imageSeconds, maxVideoSeconds } = config.values;
  overlay.webContents.send('settings', { corner, volume, showCaption, imageSeconds, maxVideoSeconds });
}

function showItem(item) {
  if (!overlayReady) return; // rejoué par did-finish-load
  endPreview();
  raiseOverlay();
  watchCursor();
  overlay.webContents.send('play', item);
  publishState();
}

/**
 * Montre « Passer » quand la souris est sur la carte. La fenêtre des médias
 * laisse passer les clics et ne voit donc pas la souris : on la relève ici,
 * pendant la lecture. Écouter toute la souris pourrait ralentir un jeu.
 */
function watchCursor() {
  if (cursorTimer || quitting) return;
  cursorTimer = setInterval(() => {
    const { x, y } = screen.getCursorScreenPoint();
    const area = overlay.getBounds();
    const left = area.x + (card?.x ?? 0);
    const top = area.y + (card?.y ?? 0);
    const over = card && x >= left && x < left + card.width && y >= top && y < top + card.height;
    if (over) showSkipButton(left + card.width, top);
    else hideSkipButton();
  }, CURSOR_MS);
}

function stopWatchingCursor() {
  clearInterval(cursorTimer);
  cursorTimer = null;
  hideSkipButton();
}

/**
 * Le bouton a sa propre fenêtre, opaque : rendre une fenêtre transparente
 * cliquable au moment du survol ne marche pas sur tous les PC.
 */
function createSkipButton() {
  skipButton = new BrowserWindow({
    ...SKIP_BUTTON,
    useContentSize: true,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: 'LiveChat',
    backgroundColor: '#ffb84d',
    webPreferences: { preload: path.join(__dirname, '..', 'overlay', 'skip-preload.js'), backgroundThrottling: false, spellcheck: false },
  });
  lockNavigation(skipButton);
  skipButton.loadFile(path.join(__dirname, '..', 'overlay', 'skip.html'));
}

function showSkipButton(right, top) {
  const x = Math.round(right - SKIP_BUTTON.width - SKIP_BUTTON_MARGIN);
  const y = Math.round(top + SKIP_BUTTON_MARGIN);
  const now = skipButton.getBounds();
  if (now.x !== x || now.y !== y) skipButton.setBounds({ x, y, ...SKIP_BUTTON });
  if (skipButton.isVisible()) return;
  skipButton.setAlwaysOnTop(true, 'screen-saver');
  skipButton.showInactive();
  skipButton.moveTop();
}

function hideSkipButton() {
  if (skipButton?.isVisible()) skipButton.hide();
}

function sendWaiting() {
  if (overlayReady) overlay.webContents.send('waiting', queue.length);
}

function hideOverlay() {
  stopWatchingCursor();
  if (overlayReady) {
    overlay.webContents.send('stop');
    overlay.hide();
  }
  publishState();
  updater?.installIfIdle();
}

/** Montre brièvement l'emplacement réel pendant qu'on règle le coin ou la taille. */
function previewPlacement() {
  if (!overlayReady) return;
  if (queue.current) return raiseOverlay();
  clearTimeout(previewTimer);
  raiseOverlay();
  overlay.webContents.send('preview', true);
  previewTimer = setTimeout(() => {
    endPreview();
    overlay.hide();
  }, PREVIEW_MS);
}

function endPreview() {
  clearTimeout(previewTimer);
  overlay.webContents.send('preview', false);
}

/**
 * YouTube (erreur 153) et TikTok (erreur 2005) refusent les lecteurs intégrés
 * qui ne s'identifient pas.
 * Une appli de bureau doit envoyer son identifiant dans l'en-tête Referer.
 */
function identifyToPlayers(session) {
  const urls = [`${HOSTS.youtube}/embed/*`, `${linkHosts.tiktok}/player/*`];
  session.webRequest.onBeforeSendHeaders({ urls }, (details, callback) => {
    callback({ requestHeaders: { ...details.requestHeaders, Referer: 'https://fr.lenyet.livechat/' } });
  });
}

/**
 * Le lecteur TikTok n'offre pas de réglage du volume : on l'applique dans sa
 * page. On n'y garde aussi que la vidéo, car en Europe une demande de cookies
 * la recouvre. Elle est masquée sans réponse : rien n'est accepté.
 */
async function setEmbedVolume() {
  const frames = overlay.webContents.mainFrame.frames.filter((f) => f.url.startsWith(`${linkHosts.tiktok}/player/`));
  const script = `(() => {
    window.livechatVolume = ${config.values.volume / 100};
    const apply = () => {
      for (const media of document.querySelectorAll('video, audio')) {
        if (media.volume !== window.livechatVolume) media.volume = window.livechatVolume;
      }
    };
    const keepOnlyVideo = () => {
      const video = document.querySelector('video');
      for (const banner of document.querySelectorAll('tiktok-cookie-banner')) banner.style.setProperty('display', 'none', 'important');
      for (let kept = video; kept && kept !== document.body; kept = kept.parentElement) {
        kept.style.removeProperty('display');
        for (const other of kept.parentElement.children) {
          if (other !== kept) other.style.setProperty('display', 'none', 'important');
        }
      }
    };
    if (!window.livechatReady) {
      window.livechatReady = true;
      setInterval(keepOnlyVideo, 200);
      keepOnlyVideo();
      for (const event of ['loadedmetadata', 'play', 'volumechange']) document.addEventListener(event, apply, true);
    }
    apply();
  })()`;
  await Promise.all(frames.map((f) => f.executeJavaScript(script).catch(() => {})));
}

/* ---------- Fenêtre de réglages ---------- */

function openSettings() {
  if (settings) {
    if (settings.isMinimized()) settings.restore();
    settings.show();
    settings.focus();
    return;
  }
  settings = new BrowserWindow({
    width: 860,
    height: 680,
    minWidth: 720,
    minHeight: 560,
    useContentSize: true,
    show: false,
    title: 'LiveChat',
    icon: path.join(ASSETS, 'icon.png'),
    backgroundColor: '#1c2030',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'settings', 'preload.js'), spellcheck: false },
  });
  lockNavigation(settings);
  settings.loadFile(path.join(__dirname, '..', 'settings', 'settings.html'));
  settings.once('ready-to-show', () => settings.show());
  settings.on('closed', () => {
    settings = null;
    updater?.installIfIdle();
  });
}

function lockNavigation(window) {
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

function describeState() {
  const primary = screen.getPrimaryDisplay().id;
  return {
    settings: config.values,
    hasToken: Boolean(config.token),
    bot: bot.describe(),
    playing: Boolean(queue.current),
    app: { version: app.getVersion(), update: updater?.status ?? 'none', next: updater?.version ?? null, percent: updater?.percent ?? 0 },
    waiting: queue.length,
    display: currentDisplay().id,
    displays: screen.getAllDisplays().map((d, i) => ({
      id: d.id,
      name: `Écran ${i + 1}${d.id === primary ? ' (principal)' : ''}`,
      width: d.size.width,
      height: d.size.height,
    })),
    skipShortcut: globalShortcut.isRegistered(SKIP_SHORTCUT) ? 'Ctrl + Alt + F10' : null,
  };
}

function publishState() {
  settings?.webContents.send('state', describeState());
  refreshTray();
}

/* ---------- Actions ---------- */

function applySettings(patch) {
  const before = { ...config.values };
  config.update(patch);
  const now = config.values;
  const changed = (...keys) => keys.some((k) => before[k] !== now[k]);

  bot.channelId = now.channelId;
  if (overlayReady) sendOverlaySettings();
  if (changed('volume') && overlayReady) setEmbedVolume();
  if (changed('corner', 'size', 'margin', 'displayId')) previewPlacement();
  if (changed('paused') && now.paused) queue.clear();
  if (changed('autostart')) applyAutostart();
  publishState();
}

function applyAutostart() {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: config.values.autostart, args: ['--hidden'] });
}

/** Réglages venant de l'interface : un invité ne choisit pas le salon. */
function updateFromUser({ guest, triedUpdate, reopenSettings, ...patch }) {
  if (config.values.guest) {
    delete patch.guildId;
    delete patch.channelId;
  }
  applySettings(patch);
}

function connectWith(input) {
  const text = String(input ?? '').trim();
  const invite = decodeInvite(text);
  if (!invite && text.startsWith('livechat-')) return { error: 'Ce code est incomplet. Recopie-le en entier.' };
  if (!text) return { error: 'Colle un code ou la clé du bot.' };
  config.token = invite ? invite.token : text;
  applySettings(
    invite
      ? { guest: true, guildId: invite.guildId, channelId: invite.channelId }
      : { guest: false, guildId: null, channelId: null },
  );
  bot.connect(config.token);
  return {};
}

function playTest() {
  queue.push([
    {
      kind: 'video',
      sources: ['../assets/test.mp4'],
      author: 'LiveChat',
      avatar: '../assets/icon.png',
      text: "Voilà ce que ça donne quand quelqu'un poste une vidéo",
    },
  ]);
}

const actions = {
  state: () => describeState(),
  update: (patch) => updateFromUser(patch),
  connect: (input) => connectWith(input),
  disconnect: () => {
    config.token = null;
    applySettings({ guest: false, guildId: null, channelId: null });
    queue.clear();
    bot.disconnect();
  },
  retry: () => bot.connect(config.token),
  updateApp: () => updater?.updateNow(),
  test: () => playTest(),
  skip: () => queue.skip(),
  copyInvite: () => {
    const { guest, guildId, channelId } = config.values;
    if (guest || !config.token || !guildId || !channelId) return false;
    clipboard.writeText(encodeInvite({ token: config.token, guildId, channelId }));
    return true;
  },
  openPortal: () => shell.openExternal(DEVELOPER_PORTAL),
  addToServer: () => {
    const id = bot.describe().applicationId;
    if (!id || config.values.guest) return;
    const query = new URLSearchParams({ client_id: id, scope: 'bot', permissions: BOT_PERMISSIONS });
    shell.openExternal(`https://discord.com/oauth2/authorize?${query}`);
  },
};

/* ---------- Réception ---------- */

let incoming = Promise.resolve();

/** Résout les liens un message après l'autre, pour jouer dans l'ordre du salon. */
function receive(items) {
  const fresh = items.filter((item) => queue.remember(item.key));
  if (!fresh.length) return;
  incoming = incoming.then(async () => {
    const resolved = await Promise.all(fresh.map(resolveItem));
    // En pause, on oublie les médias au lieu de tout déverser à la reprise.
    if (!config.values.paused) queue.push(resolved.flat());
  });
}

async function resolveItem({ link, mayEmbed, ...item }) {
  const { showText } = config.values;
  if (item.kind === 'text') {
    if (!showText) return [];
    if (mayEmbed) await new Promise((resolve) => setTimeout(resolve, EMBED_WAIT_MS));
    return queue.hasMediaFrom(item.messageId) ? [] : [item];
  }
  if (!link) return [item];
  const media = (await resolveLink(link, { hosts: linkHosts, getPage: net.fetch })).filter((m) => showText || m.kind !== 'text');
  if (!media.length && showText && item.text) return [{ ...item, kind: 'text', sources: [] }];
  return media.map((m) => ({ ...item, ...m }));
}

/* ---------- Zone de notification ---------- */

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, process.platform === 'win32' ? 'icon.ico' : 'tray.png')));
  tray.on('click', openSettings);
}

function refreshTray() {
  if (!tray) return;
  const { paused } = config.values;
  const label = { off: 'non connecté', connecting: 'connexion…', ready: 'connecté', error: 'problème de connexion' };
  tray.setToolTip(`LiveChat : ${paused ? 'en pause' : label[bot.status]}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Réglages', click: openSettings },
      { label: 'Passer ce média', enabled: Boolean(queue.current), click: () => queue.skip() },
      { label: 'Pause', type: 'checkbox', checked: paused, click: () => applySettings({ paused: !paused }) },
      { type: 'separator' },
      { label: 'Quitter', click: () => app.quit() },
    ]),
  );
}

/* ---------- Démarrage ---------- */

function start() {
  Menu.setApplicationMenu(null);
  const canEncrypt = safeStorage.isEncryptionAvailable();
  config = new Config(path.join(app.getPath('userData'), 'config.json'), {
    encrypt: (text) => (canEncrypt ? safeStorage.encryptString(text) : Buffer.from(text)).toString('base64'),
    decrypt: (data) => {
      const raw = Buffer.from(data, 'base64');
      return canEncrypt ? safeStorage.decryptString(raw) : raw.toString();
    },
  });

  bot = new Bot({ restOptions: testApi ? { api: testApi } : undefined });
  bot.channelId = config.values.channelId;
  bot.on('state', publishState);
  bot.on('media', receive);

  for (const [name, action] of Object.entries(actions)) {
    ipcMain.handle(name, (_event, argument) => action(argument));
  }
  ipcMain.handle('embed-volume', setEmbedVolume);
  ipcMain.on('card', (_event, bounds) => (card = bounds));
  ipcMain.on('skip-clicked', () => queue.skip());
  ipcMain.on('done', (_event, id) => queue.done(id));

  createOverlay();
  createSkipButton();
  createTray();
  globalShortcut.register(SKIP_SHORTCUT, () => queue.skip());
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(event, () => {
      if (queue.current) raiseOverlay();
      publishState();
    });
  }

  if (config.token) bot.connect(config.token);
  if (app.isPackaged) {
    updater = new Updater({ config, isIdle: () => !quitting && !queue.current && !settings });
    updater.on('state', publishState);
    updater.start();
  }
  refreshTray();
  // `--updated` : relance automatique après une mise à jour.
  const inBackground = process.argv.includes('--hidden') || process.argv.includes('--updated');
  if (!inBackground || !config.token || config.values.reopenSettings) openSettings();
  config.update({ reopenSettings: false });
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', openSettings);
  // Fermer les réglages laisse l'appli tourner en fond.
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => {
    quitting = true;
    // Ces minuteries toucheraient une fenêtre déjà détruite.
    clearInterval(cursorTimer);
    clearTimeout(previewTimer);
    bot?.disconnect();
  });
  app.whenReady().then(start);
} else {
  app.quit();
}
