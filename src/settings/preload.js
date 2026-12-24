'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ACTIONS = [
  'state', 'update', 'connect', 'disconnect', 'retry', 'updateApp', 'test', 'skip', 'copyInvite', 'openPortal', 'addToServer',
];

contextBridge.exposeInMainWorld('livechat', {
  ...Object.fromEntries(ACTIONS.map((name) => [name, (argument) => ipcRenderer.invoke(name, argument)])),
  onState: (listener) => ipcRenderer.on('state', (_event, state) => listener(state)),
});
