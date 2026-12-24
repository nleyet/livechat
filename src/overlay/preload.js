'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('livechat', {
  on: (channel, listener) => {
    if (['settings', 'play', 'stop', 'preview'].includes(channel)) {
      ipcRenderer.on(channel, (_event, value) => listener(value));
    }
  },
  done: (id) => ipcRenderer.send('done', id),
});
