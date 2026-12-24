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
  #manual = false;
  status = 'none'; // none | checking | current | downloading | ready | error
  version = null;
  percent = 0;

  constructor({ config, isIdle }) {
    super();
    this.#config = config;
    this.#isIdle = isIdle;
  }

  start() {
    autoUpdater.logger = null;
    autoUpdater.on('update-available', (info) => {
      this.percent = 0;
      this.#set('downloading', info.version);
    });
    autoUpdater.on('download-progress', ({ percent }) => {
      this.percent = Math.floor(percent);
      this.emit('state');
    });
    autoUpdater.on('update-not-available', () => {
      this.#manual = false;
      this.#set('current');
    });
    autoUpdater.on('update-downloaded', (info) => {
      this.#set('ready', info.version);
      if (this.#manual) this.#installNow();
      else this.installIfIdle();
    });
    autoUpdater.on('error', (error) => {
      console.error('Mise à jour :', error.message);
      this.#manual = false;
      if (this.status !== 'ready') this.#set('error');
    });
    this.#check();
    setInterval(() => this.#check(), CHECK_EVERY_MS);
  }

  /** Bouton des réglages : cherche, télécharge et installe d'une traite. */
  updateNow() {
    if (this.status === 'ready') return this.#installNow();
    this.#manual = true;
    this.#check();
  }

  #installNow() {
    this.#config.update({ triedUpdate: this.version, reopenSettings: true });
    autoUpdater.quitAndInstall(true, true);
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
    if (['checking', 'downloading', 'ready'].includes(this.status)) return;
    this.#set('checking');
    autoUpdater.checkForUpdates().catch(() => {}); // déjà signalé par `error`
  }

  #set(status, version = null) {
    this.status = status;
    this.version = version;
    this.emit('state');
  }
}

module.exports = { Updater };
