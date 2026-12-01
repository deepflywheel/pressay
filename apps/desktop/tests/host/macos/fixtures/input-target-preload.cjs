/* eslint-disable @typescript-eslint/no-require-imports -- Electron standalone fixtures and sandbox preload use CommonJS entry points. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hostProbeTarget', {
  busyEntered: (focused) =>
    ipcRenderer.send('host-probe:busy-entered', { entered: true, focused, enteredAt: Date.now() }),
});
