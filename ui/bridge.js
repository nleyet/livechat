'use strict';

// Relie une page à l'appli : `livechat.connect(code)` appelle l'action
// « connect », et l'appli répond aux écouteurs de `livechat.on`.
(() => {
  const listeners = new Map();
  const call = (name) => (argument = null) => window.__TAURI_INTERNALS__.invoke('action', { name, argument });
  const own = {
    on: (channel, listener) => listeners.set(channel, listener),
    receive: (channel, value) => listeners.get(channel)?.(value),
  };
  window.livechat = new Proxy(own, { get: (target, name) => target[name] ?? call(name) });
})();
