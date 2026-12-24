'use strict';

const MAX_WAITING = 50;
const MAX_SEEN = 500;

/** File de lecture : un seul média à l'écran, les autres attendent leur tour. */
class PlayQueue {
  #waiting = [];
  #seen = new Set();
  #nextId = 1;
  current = null;

  constructor({ play, idle }) {
    this.play = play;
    this.idle = idle;
  }

  get length() {
    return this.#waiting.length;
  }

  /** Retient un média reçu ; renvoie `false` s'il l'avait déjà été. */
  remember(key) {
    if (this.#seen.has(key)) return false;
    this.#seen.add(key);
    if (this.#seen.size > MAX_SEEN) this.#seen.delete(this.#seen.values().next().value);
    return true;
  }

  push(items) {
    for (const item of items) {
      if (this.#waiting.length < MAX_WAITING) this.#waiting.push({ ...item, id: this.#nextId++ });
    }
    if (!this.current) this.#advance();
  }

  /** Ignore les fins de lecture en retard d'un média déjà passé. */
  done(id) {
    if (this.current?.id === id) this.#advance();
  }

  skip() {
    if (this.current) this.#advance();
  }

  clear() {
    this.#waiting = [];
    this.skip();
  }

  #advance() {
    this.current = this.#waiting.shift() ?? null;
    if (this.current) this.play(this.current);
    else this.idle();
  }
}

module.exports = { PlayQueue, MAX_WAITING };
