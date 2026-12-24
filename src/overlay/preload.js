'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('livechat', {
  on: (channel, listener) => {
    if (['settings', 'play', 'stop', 'preview', 'waiting', 'cursor'].includes(channel)) {
      ipcRenderer.on(channel, (_event, value) => listener(value));
    }
  },
  setEmbedVolume: () => ipcRenderer.invoke('embed-volume'),
  setClickable: (clickable) => ipcRenderer.send('clickable', clickable),
  done: (id) => ipcRenderer.send('done', id),
});
