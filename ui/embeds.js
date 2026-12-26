'use strict';

// Protocoles : https://developers.google.com/youtube/iframe_api_reference
//              https://developers.tiktok.com/doc/embed-player

function youTubeProtocol(send, on) {
  const command = (func, ...args) => send(JSON.stringify({ event: 'command', func, args, id: 1, channel: 'widget' }));
  let hello;
  let state;
  return {
    // Le lecteur ne parle qu'à une page qui s'est annoncée, et il peut mettre
    // un moment avant d'écouter.
    loaded: () => {
      const greet = () => send(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }));
      clearInterval(hello);
      hello = setInterval(greet, 200);
      greet();
    },
    receive: (data) => {
      const { event, info } = typeof data === 'string' ? JSON.parse(data) : data;
      if (event === 'onReady' || event === 'initialDelivery') {
        if (!hello) return;
        clearInterval(hello);
        hello = null;
        for (const name of ['onStateChange', 'onError']) command('addEventListener', name);
        command('unMute');
        command('setVolume', on.volume());
        on.ready();
        command('playVideo');
      } else if (event === 'onError') {
        on.failed(info);
      } else {
        if (info?.duration) on.time(info.currentTime, info.duration);
        else if (info?.currentTime !== undefined) on.time(info.currentTime);
        const next = event === 'onStateChange' ? info : info?.playerState;
        if (next === undefined || next === state) return;
        state = next;
        if (state === 0) on.ended();
        else if (state === 1) on.playing();
        else if (state === 3) on.buffering();
      }
    },
    setVolume: (volume) => command('setVolume', volume),
    destroy: () => clearInterval(hello),
  };
}

function tikTokProtocol(send, on) {
  const command = (type, value) => send({ type, value, 'x-tiktok-player': true });
  // Compris par `player.js`, chargé dans la page du lecteur.
  const setVolume = (volume) => send({ livechatVolume: volume / 100 });
  let unmuted = false;
  return {
    loaded: () => {},
    receive: (data) => {
      if (!data?.['x-tiktok-player']) return;
      const { type, value } = data;
      if (type === 'onPlayerReady') {
        setVolume(on.volume());
        on.ready();
      } else if (type === 'onStateChange') {
        if (value === 0) on.ended();
        else if (value === 1) {
          // Rétablir le son pendant le chargement peut faire échouer la lecture.
          if (!unmuted) command('unMute');
          unmuted = true;
          on.playing();
        } else if (value === 3) on.buffering();
      } else if (type === 'onCurrentTime') {
        on.time(value.currentTime, value.duration);
      } else if (type === 'onPlayerError') {
        on.failed(value);
      }
    },
    setVolume,
    destroy: () => {},
  };
}

/** Relie un lecteur intégré aux rappels `on` : ready, playing, time, buffering, ended, failed. */
function createEmbedPlayer(site, iframe, on) {
  const send = (message) => iframe.contentWindow?.postMessage(message, '*');
  const protocol = (site === 'youtube' ? youTubeProtocol : tikTokProtocol)(send, on);
  const listener = (event) => {
    if (event.source !== iframe.contentWindow) return;
    try {
      protocol.receive(event.data);
    } catch {
      // Message interne du lecteur, sans intérêt pour nous.
    }
  };
  addEventListener('message', listener);
  iframe.addEventListener('load', protocol.loaded);
  return {
    setVolume: protocol.setVolume,
    destroy: () => {
      removeEventListener('message', listener);
      protocol.destroy();
    },
  };
}
