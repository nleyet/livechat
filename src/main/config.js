'use strict';

const fs = require('node:fs');

const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

const DEFAULTS = {
  // Arrivé avec un code d'invitation : le salon et les invitations sont gérés
  // par la personne qui a entré la clé du bot.
  guest: false,
  guildId: null,
  channelId: null,
  displayId: null,
  corner: 'bottom-right',
  size: 30,
  margin: 24,
  volume: 50,
  imageSeconds: 6,
  maxVideoSeconds: 0,
  showCaption: true,
  showText: false,
  autostart: false,
  paused: false,
  triedUpdate: null,
  reopenSettings: false,
};

const number = (min, max) => (v) => Number.isFinite(v) && v >= min && v <= max;
const boolean = (v) => typeof v === 'boolean';
const snowflake = (v) => v === null || (typeof v === 'string' && /^\d{5,25}$/.test(v));

const VALID = {
  guest: boolean,
  guildId: snowflake,
  channelId: snowflake,
  displayId: (v) => v === null || typeof v === 'number',
  corner: (v) => CORNERS.includes(v),
  size: number(10, 80),
  margin: number(0, 200),
  volume: number(0, 100),
  imageSeconds: number(1, 60),
  maxVideoSeconds: number(0, 600),
  showCaption: boolean,
  showText: boolean,
  autostart: boolean,
  paused: boolean,
  reopenSettings: boolean,
  triedUpdate: (v) => v === null || (typeof v === 'string' && v.length < 50),
};

/** Ne garde que les réglages connus et valides. */
function sanitize(values) {
  return Object.fromEntries(
    Object.entries(values ?? {}).filter(([k, v]) => Object.hasOwn(VALID, k) && VALID[k](v)),
  );
}

class Config {
  #file;
  #cipher;
  #token = null;

  /** `cipher` chiffre la clé du bot sur le disque (DPAPI sous Windows). */
  constructor(file, cipher) {
    this.#file = file;
    this.#cipher = cipher;
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // Premier lancement, ou fichier illisible : on repart des valeurs par défaut.
    }
    this.values = { ...DEFAULTS, ...sanitize(saved) };
    if (typeof saved?.token === 'string') {
      try {
        this.#token = cipher.decrypt(saved.token);
      } catch {
        // Clé chiffrée par un autre compte Windows : il faudra la ressaisir.
      }
    }
  }

  get token() {
    return this.#token;
  }

  set token(value) {
    this.#token = value || null;
    this.#save();
  }

  update(patch) {
    Object.assign(this.values, sanitize(patch));
    this.#save();
  }

  #save() {
    const data = { ...this.values };
    if (this.#token) data.token = this.#cipher.encrypt(this.#token);
    const temp = `${this.#file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2));
    fs.renameSync(temp, this.#file);
  }
}

const INVITE_PREFIX = 'livechat-';

/** Code à donner aux amis : il contient la clé du bot et le salon à écouter. */
function encodeInvite({ token, guildId, channelId }) {
  return INVITE_PREFIX + Buffer.from(JSON.stringify([token, guildId, channelId])).toString('base64url');
}

function decodeInvite(code) {
  const text = String(code ?? '').trim();
  if (!text.startsWith(INVITE_PREFIX)) return null;
  try {
    const [token, guildId, channelId] = JSON.parse(
      Buffer.from(text.slice(INVITE_PREFIX.length), 'base64url').toString('utf8'),
    );
    if (typeof token !== 'string' || !token || !guildId || !channelId) return null;
    if (!snowflake(guildId) || !snowflake(channelId)) return null;
    return { token, guildId, channelId };
  } catch {
    return null;
  }
}

module.exports = { Config, DEFAULTS, sanitize, encodeInvite, decodeInvite };
