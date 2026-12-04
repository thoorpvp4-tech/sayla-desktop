// Sayla 1.3 (computer): the bridge between the app page and the program.
// The page gets window.saylaDesktop with the same shape as the iPhone widget plugin (update / takeAction / addListener),
// so the same summary of today feeds the tray icon, the jump list and the Ctrl+Shift+Space shortcut.
// Only the Sayla app page gets it (never Google's sign-in page or any other site).
const { contextBridge, ipcRenderer } = require('electron');

const arg = (process.argv || []).find((a) => a.startsWith('--sayla-origin='));
const ORIGIN = arg ? arg.slice('--sayla-origin='.length) : 'https://app.getsayla.com';

if (location.origin === ORIGIN) {
  contextBridge.exposeInMainWorld('saylaDesktop', {
    platform: process.platform,
    // { data: "<json of today>" } (the same JSON the iPhone widgets get)
    update: (o) => ipcRenderer.invoke('sd:update', String((o && o.data) || '')),
    // what the tray, jump list or shortcut asked for ("falar" or "hoje"), once
    takeAction: () => ipcRenderer.invoke('sd:take'),
    addListener: (ev, cb) => {
      if (ev !== 'action' || typeof cb !== 'function') return;
      ipcRenderer.on('sd:action', (_e, a) => cb({ action: String(a || '') }));
    }
  });
}
