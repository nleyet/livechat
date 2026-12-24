'use strict';

const { EventEmitter } = require('node:events');
const { autoUpdater } = require('electron-updater');

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * Cherche, télécharge et installe les nouvelles versions sans rien demander.
 * L'installation relance l'appli : elle attend donc que `isIdle` dise oui.
 */
class Updater extends EventEmitter {
  #config;
  #isIdle;
  status = 'none'; // none | current | downloading | ready | error
  version = null;

  constructor({ config, isIdle }) {
    super();
    this.#config = config;
    this.#isIdle = isIdle;
  }

  start() {
    autoUpdater.logger = null;
    autoUpdater.on('update-available', (info) => this.#set('downloading', info.version));
    autoUpdater.on('update-not-available', () => this.#set('current'));
    autoUpdater.on('update-downloaded', (info) => {
      this.#set('ready', info.version);
      this.installIfIdle();
    });
    autoUpdater.on('error', (error) => {
      console.error('Mise à jour :', error.message);
      if (this.status !== 'ready') this.#set('error');
    });
    this.#check();
    setInterval(() => this.#check(), CHECK_EVERY_MS);
  }

  installIfIdle() {
    if (this.status !== 'ready' || !this.#isIdle()) return;
    // Une installation qui échoue ne doit pas relancer l'appli en boucle : on
    // n'essaie qu'une fois par version, puis on laisse faire la fermeture.
    if (this.#config.values.triedUpdate === this.version) return;
    this.#config.update({ triedUpdate: this.version });
    autoUpdater.quitAndInstall(true, true);
  }

  #check() {
    if (this.status === 'ready' || this.status === 'downloading') return;
    autoUpdater.checkForUpdates().catch(() => {}); // déjà signalé par `error`
  }

  #set(status, version = null) {
    this.status = status;
    this.version = version;
    this.emit('state');
  }
}

module.exports = { Updater };
