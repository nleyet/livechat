'use strict';

const $ = (id) => document.getElementById(id);
let state = null;
let view = null;

/* ---------- Affichage de l'état ---------- */

function showView(name) {
  view = name;
  for (const id of ['display', 'connection']) {
    $(`view-${id}`).hidden = id !== name;
    $(`tab-${id}`).setAttribute('aria-selected', String(id === name));
  }
}

function fillSelect(select, options, selected, placeholder) {
  const wanted = JSON.stringify([options, placeholder]);
  // Reconstruire une liste ouverte la refermerait sous le curseur.
  if (select.dataset.options !== wanted) {
    select.dataset.options = wanted;
    select.replaceChildren(...options.map((o) => new Option(o.name, o.id)));
    if (placeholder) {
      const empty = new Option(placeholder, '');
      empty.disabled = true;
      select.prepend(empty);
    }
  }
  select.value = options.some((o) => String(o.id) === String(selected)) ? String(selected) : '';
  select.disabled = options.length === 0;
}

function statusText({ settings, hasToken, bot }, channel) {
  if (!hasToken) return 'Non connecté';
  if (bot.status === 'error') return 'Problème de connexion';
  if (bot.status !== 'ready') return 'Connexion à Discord…';
  if (!settings.channelId && !settings.guest) return 'Choisis un salon à écouter';
  if (!channel) return 'Salon introuvable';
  return settings.paused ? `En pause (#${channel.name})` : `Écoute #${channel.name}`;
}

function renderUpdate({ version, update, next, percent }) {
  const button = $('update-app');
  button.hidden = update === 'none';
  button.disabled = update === 'checking' || update === 'downloading';
  button.textContent = {
    checking: 'Recherche…',
    downloading: `Téléchargement… ${percent} %`,
    ready: `Installer la ${next}`,
  }[update] ?? 'Rechercher des mises à jour';
  const detail = {
    current: ', à jour',
    downloading: `, la ${next} arrive`,
    error: ', impossible de vérifier les mises à jour',
  }[update] ?? '';
  $('version').textContent = `Version ${version}${detail}`;
}

function renderDisplay({ settings, displays, display, playing, shortcuts, app }) {
  renderUpdate(app);
  for (const input of document.querySelectorAll('[data-setting]')) {
    const value = settings[input.dataset.setting];
    if (input.type === 'checkbox') input.checked = value;
    else if (input !== document.activeElement || !input.matches(':active')) input.value = value;
    if (input.type === 'range') showSliderValue(input);
  }
  for (const radio of document.querySelectorAll('[name="corner"]')) radio.checked = radio.value === settings.corner;

  const current = displays.find((d) => d.id === display);
  if (current) {
    $('screen').style.aspectRatio = `${current.width} / ${current.height}`;
    drawGhost(settings, current);
  }

  $('display-field').hidden = displays.length < 2;
  fillSelect($('display'), displays, display);
  $('max-video').value = String(settings.maxVideoSeconds);
  $('skip').disabled = !playing;
  renderShortcuts(shortcuts);
}

/** Rectangle à l'échelle, tel qu'une vidéo 16:9 apparaîtra sur l'écran. */
function drawGhost({ corner, size, margin }, screenSize) {
  const [vertical, horizontal] = corner.split('-');
  const marginX = (margin / screenSize.width) * 100;
  const marginY = (margin / screenSize.height) * 100;
  const width = Math.min(size, 100 - 2 * marginX);
  const height = Math.min((width * screenSize.width * 9) / 16 / screenSize.height, 100 - 2 * marginY);
  const top = vertical === 'top' ? marginY : 100 - marginY - height;
  const left = horizontal === 'left' ? marginX : 100 - marginX - width;
  $('ghost').style.inset = `${top}% ${100 - left - width}% ${100 - top - height}% ${left}%`;
}

function showSliderValue(input) {
  const unit = input.dataset.unit;
  input.parentElement.querySelector('output').textContent = `${input.value}${unit.startsWith('%') ? '' : ' '}${unit}`;
}

function renderConnection({ settings, hasToken, bot }, guild, channel) {
  const ready = bot.status === 'ready';
  $('setup').hidden = hasToken;
  $('connected').hidden = !hasToken;
  const { guest } = settings;
  $('invite').hidden = guest || !(ready && channel);
  $('channel-fields').hidden = guest;
  $('add-server').hidden = guest;
  $('guest-note').hidden = !(guest && ready);
  $('guest-note').textContent = channel
    ? `Tu écoutes #${channel.name} sur ${guild.name}. Seule la personne qui a créé le bot peut changer de salon ou inviter des gens.`
    : "Le salon de ton code n'existe plus, ou le bot n'y a plus accès. Demande un nouveau code, puis déconnecte-toi pour le coller.";
  $('bot-name').textContent = bot.botName ? `Connecté avec ${bot.botName}` : 'Connexion à Discord';
  $('people').hidden = !(ready && bot.people);
  $('people').textContent = bot.people > 1
    ? `${bot.people} personnes ont LiveChat ouvert en ce moment, toi compris.`
    : 'Tu es la seule personne à avoir LiveChat ouvert en ce moment.';
  $('problem').textContent = bot.problem ?? '';
  $('no-guild').hidden = guest || !(ready && bot.guilds.length === 0);
  $('add-server').disabled = !ready;
  $('retry').hidden = bot.status !== 'error';
  fillSelect($('guild'), bot.guilds, guild?.id, 'Choisis un serveur');
  fillSelect($('channel'), guild?.channels ?? [], settings.channelId, 'Choisis un salon');
}

function render(next) {
  state = next;
  const guild = state.bot.guilds.find((g) => g.id === state.settings.guildId);
  const channel = guild?.channels.find((c) => c.id === state.settings.channelId);
  $('status').dataset.status = state.bot.status;
  $('status').querySelector('span').textContent = statusText(state, channel);
  renderDisplay(state);
  renderConnection(state, guild, channel);
  if (!view) showView(state.hasToken && state.settings.channelId ? 'display' : 'connection');
}

/* ---------- Interactions ---------- */

for (const id of ['display', 'connection']) $(`tab-${id}`).addEventListener('click', () => showView(id));

for (const input of document.querySelectorAll('[data-setting]')) {
  input.addEventListener('input', () => {
    if (input.type === 'range') showSliderValue(input);
    livechat.update({ [input.dataset.setting]: input.type === 'checkbox' ? input.checked : Number(input.value) });
  });
}
for (const radio of document.querySelectorAll('[name="corner"]')) {
  radio.addEventListener('change', () => livechat.update({ corner: radio.value }));
}
$('display').addEventListener('change', (e) => livechat.update({ display: e.target.value }));
$('max-video').addEventListener('change', (e) => livechat.update({ maxVideoSeconds: Number(e.target.value) }));
$('guild').addEventListener('change', (e) => livechat.update({ guildId: e.target.value, channelId: null }));
$('channel').addEventListener('change', (e) => livechat.update({ channelId: e.target.value }));

$('connect-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const { error } = await livechat.connect($('secret').value);
  $('form-error').textContent = error ?? '';
  if (!error) $('secret').value = '';
});

$('test').addEventListener('click', () => livechat.test());
$('update-app').addEventListener('click', () => livechat.updateApp());
$('skip').addEventListener('click', () => livechat.skip());
$('portal').addEventListener('click', () => livechat.openPortal());
$('add-server').addEventListener('click', () => livechat.addToServer());
$('retry').addEventListener('click', () => livechat.retry());
$('disconnect').addEventListener('click', () => livechat.disconnect());

/* ---------- Raccourcis ---------- */

const KEY_NAMES = {
  Super: navigator.platform.startsWith('Win') ? 'Windows' : 'Super', Shift: 'Maj',
  ArrowUp: 'Haut', ArrowDown: 'Bas', ArrowLeft: 'Gauche', ArrowRight: 'Droite',
  Space: 'Espace', Insert: 'Inser', Delete: 'Suppr', Home: 'Début', End: 'Fin',
  PageUp: 'Page préc.', PageDown: 'Page suiv.', ScrollLock: 'Arrêt défil.',
  NumpadAdd: 'Pavé +', NumpadSubtract: 'Pavé -', NumpadMultiply: 'Pavé *', NumpadDivide: 'Pavé /', NumpadDecimal: 'Pavé .',
};
const MODIFIERS = ['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS'];
/** Raccourci en cours de choix : « skip » ou « pause ». */
let choosing = null;

/** « Ctrl+Alt+KeyK » donne « Ctrl + Alt + K ». */
function keysLabel(keys) {
  const name = (key) => KEY_NAMES[key] ?? key.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Pavé ');
  return keys.split('+').map(name).join(' + ');
}

/** Touche au sens de l'appli. Les lettres suivent le clavier : A reste A en AZERTY. */
function keyOf({ code, keyCode }) {
  if (keyCode >= 65 && keyCode <= 90) return `Key${String.fromCharCode(keyCode)}`;
  const known = /^(F\d+|Digit\d|Numpad(\d|Add|Subtract|Multiply|Divide|Decimal)|Arrow\w+|Space|Insert|Delete|Home|End|Page\w+|Pause|ScrollLock)$/;
  return known.test(code) ? code : null;
}

function renderShortcuts(shortcuts) {
  for (const row of document.querySelectorAll('.shortcut')) {
    const { command } = row.dataset;
    const { keys, active } = shortcuts[command];
    const [choose, remove] = row.querySelectorAll('button');
    const chosen = choosing === command;
    choose.classList.toggle('choosing', chosen);
    const taken = keys && !active && !choosing ? ' (déjà pris)' : '';
    choose.textContent = chosen ? 'Appuie sur les touches…' : keys ? keysLabel(keys) + taken : 'Aucun';
    remove.hidden = chosen || !keys;
  }
}

function choose(command) {
  choosing = command;
  $('shortcut-error').textContent = '';
  renderShortcuts(state.shortcuts);
}

function cancelChoice() {
  if (!choosing) return;
  choose(null);
  livechat.chooseShortcut(false);
}

async function setShortcut(command, keys) {
  choose(null);
  const { error } = await livechat.setShortcut({ command, keys });
  $('shortcut-error').textContent = error ?? '';
}

for (const row of document.querySelectorAll('.shortcut')) {
  const { command } = row.dataset;
  const [button, remove] = row.querySelectorAll('button');
  button.addEventListener('click', () => {
    if (choosing === command) return cancelChoice();
    choose(command);
    livechat.chooseShortcut(true);
  });
  remove.addEventListener('click', () => setShortcut(command, ''));
}
addEventListener('blur', cancelChoice);
addEventListener('pointerdown', (event) => {
  if (!event.target.closest('.shortcut')) cancelChoice();
});
addEventListener('keydown', (event) => {
  if (!choosing) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat || MODIFIERS.includes(event.key)) return;
  const held = [
    (event.ctrlKey || event.getModifierState('AltGraph')) && 'Ctrl',
    (event.altKey || event.getModifierState('AltGraph')) && 'Alt',
    event.shiftKey && 'Shift',
    event.metaKey && 'Super',
  ].filter(Boolean);
  if (event.key === 'Escape' && !held.length) return cancelChoice();
  const key = keyOf(event);
  if (key) setShortcut(choosing, [...held, key].join('+'));
  else $('shortcut-error').textContent = 'Prends plutôt une lettre, un chiffre ou une touche F1 à F12.';
}, true);
// Une barre d'espace relâchée ne doit pas cliquer sur le bouton qu'on vient de régler.
addEventListener('keyup', (event) => event.target.closest?.('.shortcut') && event.key === ' ' && event.preventDefault(), true);

let copiedTimer;
$('copy-invite').addEventListener('click', async () => {
  const copied = await livechat.copyInvite();
  $('copy-invite').textContent = copied ? 'Code copié' : 'Copie impossible';
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    $('copy-invite').textContent = "Copier le code d'invitation";
  }, 2500);
});

livechat.on('state', render);
livechat.state().then(render);
