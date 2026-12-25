'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('livechat', { skip: () => ipcRenderer.send('skip-clicked') });
