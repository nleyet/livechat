'use strict';

const { EventEmitter } = require('node:events');
const { Client, Events, GatewayIntentBits } = require('discord.js');
const { extractMedia } = require('./media');

const RETRY_MS = 15_000;
// Un aperçu de lien arrive dans les secondes qui suivent le message. Au-delà,
// une modification d'un vieux message ne doit rien relancer à l'écran.
const EMBED_WINDOW_MS = 60_000;

const PROBLEMS = {
  token: "Discord refuse la clé du bot. Vérifie que tu l'as copiée en entier, ou génère-en une nouvelle.",
  intent:
    "Il manque une autorisation au bot. Sur le portail Discord, page « Bot », active « Message Content Intent » puis reconnecte-toi.",
};

function fatalProblem(error, closeCode) {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`;
  if (closeCode === 4014 || /disallowed intents/i.test(text)) return PROBLEMS.intent;
  if (closeCode === 4004 || error?.status === 401 || /TokenInvalid|invalid token|authentication failed/i.test(text)) {
    return PROBLEMS.token;
  }
  return null;
}

/**
 * Connexion à Discord.
 * Émet `state` à chaque changement et `media` quand le salon choisi reçoit
 * quelque chose à afficher.
 */
class Bot extends EventEmitter {
  #client = null;
  #retry = null;
  #restOptions;
  channelId = null;
  status = 'off'; // off | connecting | ready | error
  problem = null;

  constructor({ restOptions } = {}) {
    super();
    this.#restOptions = restOptions;
  }

  connect(token) {
    this.disconnect();
    if (!token) return;
    this.#setStatus('connecting');

    const client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
      ...(this.#restOptions && { rest: this.#restOptions }),
    });
    this.#client = client;
    const isCurrent = () => this.#client === client;

    const fail = (error, closeCode) => {
      if (!isCurrent()) return;
      const problem = fatalProblem(error, closeCode);
      this.#drop();
      if (problem) {
        this.#setStatus('error', problem);
      } else {
        // Typiquement : le PC vient de démarrer et n'a pas encore de réseau.
        this.#setStatus('connecting', 'Discord est injoignable, nouvel essai dans quelques secondes.');
        this.#retry = setTimeout(() => this.connect(token), RETRY_MS);
      }
    };

    client.on(Events.ClientReady, () => isCurrent() && this.#setStatus('ready'));
    client.on(Events.ShardReconnecting, () => isCurrent() && this.#setStatus('connecting'));
    client.on(Events.ShardResume, () => isCurrent() && this.#setStatus('ready'));
    client.on(Events.ShardReady, () => isCurrent() && client.isReady() && this.#setStatus('ready'));
    client.on(Events.ShardDisconnect, (event) => fail(null, event?.code));
    client.on(Events.Invalidated, () => fail(null));
    client.on(Events.Error, (error) => console.error('Discord :', error.message));

    for (const event of [
      Events.GuildCreate,
      Events.GuildDelete,
      Events.ChannelCreate,
      Events.ChannelDelete,
      Events.ChannelUpdate,
      Events.GuildRoleUpdate,
      Events.GuildMemberUpdate,
    ]) {
      client.on(event, () => isCurrent() && this.emit('state'));
    }

    client.on(Events.MessageCreate, (message) => isCurrent() && this.#onMessage(message));
    client.on(Events.MessageUpdate, (_old, message) => {
      if (isCurrent() && Date.now() - message.createdTimestamp < EMBED_WINDOW_MS) this.#onMessage(message);
    });

    client.login(token).catch((error) => fail(error));
  }

  disconnect() {
    this.#drop();
    this.#setStatus('off');
  }

  /** Serveurs et salons visibles par le bot, pour les listes de l'interface. */
  describe() {
    const client = this.#client;
    const ready = client?.isReady() ?? false;
    const guilds = !ready
      ? []
      : [...client.guilds.cache.values()]
          .map((guild) => ({
            id: guild.id,
            name: guild.name,
            channels: [...guild.channels.cache.values()]
              .filter((c) => c.isTextBased() && !c.isThread() && c.viewable)
              .sort((a, b) => (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) || a.rawPosition - b.rawPosition)
              .map((c) => ({ id: c.id, name: c.name })),
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
    return {
      status: this.status,
      problem: this.problem,
      botName: ready ? client.user.username : null,
      applicationId: ready ? client.application.id : null,
      guilds,
    };
  }

  #onMessage(message) {
    if (!this.channelId || message.channelId !== this.channelId) return;
    // Ni bots, ni webhooks, ni annonces de Discord (arrivées, épingles…).
    if (message.author?.bot || message.webhookId || message.system) return;
    const items = extractMedia(message);
    if (items.length) this.emit('media', items);
  }

  #drop() {
    clearTimeout(this.#retry);
    const client = this.#client;
    this.#client = null;
    client?.destroy().catch(() => {});
  }

  #setStatus(status, problem = null) {
    this.status = status;
    this.problem = problem;
    this.emit('state');
  }
}

module.exports = { Bot, fatalProblem };
