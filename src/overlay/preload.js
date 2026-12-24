'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('livechat', {
  on: (channel, listener) => {
    if (['settings', 'play', 'stop', 'preview', 'waiting'].includes(channel)) {
      ipcRenderer.on(channel, (_event, value) => listener(value));
    }
  },
  setEmbedVolume: () => ipcRenderer.invoke('embed-volume'),
  done: (id) => ipcRenderer.send('done', id),
});
