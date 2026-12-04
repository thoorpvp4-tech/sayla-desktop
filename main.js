// Sayla for Windows and Mac.
// The program opens the real Sayla app in its own window, so every update we publish reaches it automatically.
const { app, BrowserWindow, shell, session, systemPreferences, Menu, Tray, globalShortcut, ipcMain, nativeImage } = require('electron');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

// Tests only: SAYLA_URL=http://localhost:9002/ npm start opens a local copy of the app. The installed program
// (app.isPackaged) always opens the real app.
const DEV_URL = !app.isPackaged && process.env.SAYLA_URL ? process.env.SAYLA_URL : '';
const APP_URL = DEV_URL || 'https://app.getsayla.com/';
const APP_HOST = new URL(APP_URL).host;
const APP_ORIGIN = new URL(APP_URL).origin;
// Compare the exact host (https only). A substring check let 'https://other.site/?app.getsayla.com' through,
// which opened that site inside the Sayla window and gave it the microphone.
const hostOf = (u) => { try { const x = new URL(u); return x.protocol === 'https:' ? x.host : ''; } catch (e) { return ''; } };
const isApp = (u) => { try { return new URL(u).origin === APP_ORIGIN; } catch (e) { return false; } }; // exact origin (https in the real program)
// only web and email links go to the system (never file:, custom protocols or anything else)
const openOutside = (u) => { try { if (['https:', 'http:', 'mailto:'].includes(new URL(u).protocol)) shell.openExternal(u); } catch (e) {} };

// Continue with Google, in the system browser. Google refuses sign-in inside embedded apps ("This browser or app may not
// be secure"), and a Google popup opened in the browser cannot hand the sign-in back to this window (blank page).
// So: a one-off server on 127.0.0.1 waits for a 2-minute single-use code; the browser opens
// app.getsayla.com/entrar-pc.html, signs in there and sends the code back with the random `state` we created.
// Then the app opens /#handoff=<code> (the app asks before logging in). The browser is left without a session.
let loginSrv = null, loginTimer = null;
const stopLogin = () => { clearTimeout(loginTimer); if (loginSrv) { try { loginSrv.close(); } catch (e) {} loginSrv = null; } };
const donePage = (ok) => `<!doctype html><meta charset="utf-8"><title>Sayla</title><body style="margin:0;height:100vh;display:grid;place-items:center;font-family:Segoe UI,-apple-system,sans-serif;color:#1c1c1e;text-align:center"><div><div style="width:64px;height:64px;border-radius:18px;margin:0 auto 16px;background:linear-gradient(135deg,#ff8a3d,#ff4d8d 50%,#8b6cff)"></div><h1 style="font-size:24px;margin:0 0 8px">${ok ? 'Pronto · Done' : 'Este link já não vale · This link expired'}</h1><p style="color:#8e8e93;margin:0">${ok ? 'Volta ao programa da Sayla. Podes fechar este separador.<br>Go back to the Sayla app. You can close this tab.' : 'No programa, carrega outra vez em Continuar com Google.<br>In the app, click Continue with Google again.'}</p></div>`;
function googleInBrowser() {
  stopLogin();
  const state = crypto.randomBytes(16).toString('hex');
  loginSrv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname !== '/sayla-login') { res.writeHead(404); return res.end(); }
    const code = u.searchParams.get('code') || '';
    const good = u.searchParams.get('state') === state && /^[A-Za-z0-9_-]{20,60}$/.test(code);
    res.writeHead(good ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(donePage(good));
    if (!good) return;
    stopLogin();
    // a new query string forces a full load: only a #hash change would not reload, and the app reads #handoff on start
    if (win) { win.loadURL(APP_URL + '?pc=' + Date.now() + '#handoff=' + code); if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });
  loginSrv.on('error', stopLogin);
  loginSrv.listen(0, '127.0.0.1', () => {
    openOutside(APP_URL + 'entrar-pc?port=' + loginSrv.address().port + '&state=' + state);
    loginTimer = setTimeout(stopLogin, 10 * 60e3); // nobody came back in 10 minutes: stop listening
  });
}
const isGoogleLogin = (u) => hostOf(u) === 'accounts.google.com';

// Only one Sayla window at a time: opening it again brings the existing one to the front.
if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;

/* ---------- 1.3: the iPhone widgets, on the computer ----------
   The app sends the same summary of today it sends to the iPhone widgets (sayla.js, wgSend) through preload.js.
   - Tray icon next to the clock: tooltip "N to do · Up next", menu with "Talk to Sayla", Today and today's tasks.
   - Ctrl+Shift+Space anywhere: Sayla comes to the front and listens (dark listening screen, like the iPhone button).
   - Right-click on the taskbar icon (jump list): "Talk to Sayla" and "Today".
   - Closing the window keeps Sayla next to the clock (so the shortcut works); "Quit" in the tray menu closes it.
   The texts come in the person's language with the summary (English until the app sends it). */
const TALK_KEY = 'CommandOrControl+Shift+Space';
let tray = null, today = null, pending = '', quitting = false, hidTip = false, lastTasks = '';
const T = (k, d) => (today && today.s && typeof today.s[k] === 'string' && today.s[k]) || d;
const dayKey = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const actionArg = (argv) => { const a = (argv || []).find((x) => /^--sayla=(falar|hoje)$/.test(x)); return a ? a.slice(8) : ''; };
pending = actionArg(process.argv); // opened from the jump list while closed

function showWin() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function act(a) {
  pending = a;
  showWin();
  if (win) win.webContents.send('sd:action', a);
}
function trayIcon() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  return img.isEmpty() ? img : img.resize({ width: process.platform === 'darwin' ? 18 : 32, height: process.platform === 'darwin' ? 18 : 32, quality: 'best' });
}
function refreshTray() {
  if (!tray) return;
  const ts = today && today.day === dayKey() && Array.isArray(today.tasks) ? today.tasks : [];
  const open = ts.filter((t) => !t.done), now = Date.now() / 1000;
  const next = open.find((t) => t.at && t.at >= now - 15 * 60) || open.find((t) => !t.at) || null;
  const tip = !today ? 'Sayla'
    : !ts.length ? 'Sayla · ' + T('ask', 'What do you need to do?')
    : !open.length ? 'Sayla · ' + T('done', 'Day done')
    : 'Sayla · ' + open.length + ' ' + T('left', 'to do') + (next ? '\n' + T('next', 'Up next') + ': ' + next.title + (next.time ? ' · ' + next.time : '') : '');
  tray.setToolTip(tip.slice(0, 127)); // Windows cuts tooltips at 127 characters
  const items = ts.slice(0, 7).map((t) => ({ label: ((t.time ? t.time + '   ' : '') + t.title).replace(/&/g, '&&'), type: 'checkbox', checked: !!t.done, click: () => { act('hoje'); refreshTray(); } })); // o visto só muda na app: carregar abre o Hoje e repõe o visto
  if (ts.length > 7) items.push({ label: '+' + (ts.length - 7), click: () => act('hoje') });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: T('gTalk', 'Talk to Sayla'), accelerator: TALK_KEY, registerAccelerator: false, click: () => act('falar') },
    { label: T('today', 'Today') + (today && today.dl ? ' · ' + today.dl : ''), click: () => act('hoje') },
    ...(items.length ? [{ type: 'separator' }, ...items] : []),
    { type: 'separator' },
    { label: T('menuOpen', T('open', 'Open Sayla')), click: showWin }, // 1.3: "Abrir a Sayla" (como "Sair da Sayla"); app antiga manda só "open"
    { label: T('quit', 'Quit'), click: () => { quitting = true; app.quit(); } }
  ]));
  if (DEV_URL) console.log('[tray] ' + tip.split('\n').join(' | ') + ' || ' + items.map((i) => (i.checked ? '[x] ' : '[ ] ') + i.label).join(' ; '));
  if (DEV_URL && process.env.SAYLA_SHOWMENU && today && !refreshTray.shown) { refreshTray.shown = 1; setTimeout(() => tray.popUpContextMenu(), 800); } // tests: show the menu for a screenshot
  // jump list (right-click on the taskbar icon), only when the texts change
  const jl = T('gTalk', 'Talk to Sayla') + '|' + T('today', 'Today');
  if (process.platform === 'win32' && jl !== lastTasks) {
    lastTasks = jl;
    try {
      app.setUserTasks([
        { program: process.execPath, arguments: '--sayla=falar', iconPath: process.execPath, iconIndex: 0, title: T('gTalk', 'Talk to Sayla'), description: T('gTalk', 'Talk to Sayla') },
        { program: process.execPath, arguments: '--sayla=hoje', iconPath: process.execPath, iconIndex: 0, title: T('today', 'Today'), description: T('today', 'Today') }
      ]);
    } catch (e) {}
  }
}
ipcMain.handle('sd:update', (e, j) => {
  if (!isApp(e.senderFrame && e.senderFrame.url)) return { ok: false };
  try { const d = JSON.parse(String(j)); if (d && typeof d === 'object') today = d; } catch (err) { return { ok: false }; }
  refreshTray();
  return { ok: true };
});
ipcMain.handle('sd:take', (e) => {
  if (!isApp(e.senderFrame && e.senderFrame.url)) return { action: '' };
  const a = pending; pending = '';
  return { action: a };
});

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    title: 'Sayla',
    backgroundColor: '#ffffff',
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true,
      preload: path.join(__dirname, 'preload.js'), additionalArguments: ['--sayla-origin=' + APP_ORIGIN] }
  });

  // 1.3: closing the window keeps Sayla next to the clock (the shortcut and the tray keep working)
  win.on('close', (e) => {
    if (quitting || !tray) return;
    e.preventDefault(); win.hide();
    if (!hidTip && process.platform === 'win32') {
      hidTip = true;
      try { tray.displayBalloon({ iconType: 'none', title: 'Sayla', content: T('bgrun', 'Sayla is still here, next to the clock.') + ' ' + T('gTalk', 'Talk to Sayla') + ': Ctrl+Shift+Space', noSound: true }); } catch (err) {}
    }
  });
  win.on('closed', () => { win = null; });

  // the app recognises the program (and hides its own "Install the app" button)
  win.webContents.setUserAgent(win.webContents.getUserAgent() + ' SaylaDesktop/' + app.getVersion());
  win.loadURL(APP_URL);
  win.once('ready-to-show', () => win.show());
  // 1.3: minWidth counts the window border, so at the smallest size the page was 1008 px wide and the app showed the
  // phone layout (the computer layout starts at 1024). Keep the page itself at least 1024 x 640.
  try { const [w, h] = win.getSize(), [cw, ch] = win.getContentSize(); win.setMinimumSize(1024 + (w - cw), 640 + (h - ch)); } catch (e) {}

  // no connection: show a friendly page and try again
  win.webContents.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return;
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><meta charset="utf-8"><title>Sayla</title>
      <body style="margin:0;height:100vh;display:grid;place-items:center;font-family:Inter,Segoe UI,-apple-system,sans-serif;color:#1c1c1e;text-align:center">
      <div><div style="width:72px;height:72px;border-radius:22px;margin:0 auto 18px;background:linear-gradient(135deg,#ff8a3d,#ff4d8d 50%,#8b6cff)"></div>
      <h1 style="font-size:26px;margin:0 0 8px">No internet connection</h1><p style="color:#8e8e93;margin:0 0 20px">Sayla will open as soon as you're back online.</p>
      <button onclick="location.href='${APP_URL}'" style="font:inherit;font-weight:600;border:0;border-radius:12px;padding:12px 20px;background:#1c1c1e;color:#fff;cursor:pointer">Try again</button></div>
      <script>addEventListener('online',()=>location.href='${APP_URL}')</script>`));
  });
}

// v1.0.3: the same rules for EVERY window and frame (before, only the main window had them, so a window opened by the
// app could navigate anywhere). Links to other sites (WhatsApp, Google, legal pages…) open in the normal browser.
app.on('web-contents-created', (e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isApp(url)) return { action: 'allow' };
    if (isGoogleLogin(url)) googleInBrowser(); // the Google button's popup: sign in through the browser instead
    else openOutside(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (ev, url) => { if (!isApp(url) && hostOf(url) !== 'accounts.google.com') { ev.preventDefault(); openOutside(url); } });
  // main frame only: iframes (Google button, Cloudflare Turnstile) may redirect inside themselves
  contents.on('will-redirect', (ev, url, inPlace, isMainFrame) => { if (isMainFrame && !isApp(url) && hostOf(url) !== 'accounts.google.com' && !/^data:/.test(url)) { ev.preventDefault(); openOutside(url); } });
  contents.on('will-attach-webview', (ev) => ev.preventDefault()); // no <webview> tags
});

app.on('second-instance', (e, argv) => { const a = actionArg(argv); if (a) act(a); else showWin(); });
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch (e) {} });

app.whenReady().then(async () => {
  // microphone for voice notes (Sayla only)
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    const ok = ['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(permission) && isApp(wc.getURL());
    cb(ok);
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => ['media', 'notifications'].includes(permission) && isApp(String(origin)));
  if (process.platform === 'darwin') { try { await systemPreferences.askForMediaAccess('microphone'); } catch (e) {} }

  // simple menu: on Mac it is needed for copy/paste and Cmd+Q; on Windows it stays hidden
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' }
  ]));

  createWindow();

  // 1.3: tray icon, shortcut and jump list (see refreshTray)
  try { tray = new Tray(trayIcon()); tray.on('click', showWin); refreshTray(); } catch (e) { tray = null; }
  try { globalShortcut.register(TALK_KEY, () => act('falar')); } catch (e) {} // if another program already uses it, Sayla just goes without
  setInterval(refreshTray, 60e3); // "Up next" moves on by itself at the time of each task
  // tests only (not in the installed program): the test writes 'size W H', 'close' or 'state' to the file in SAYLA_CMD
  if (DEV_URL && process.env.SAYLA_CMD) setInterval(() => { let c = ''; try { c = fs.readFileSync(process.env.SAYLA_CMD, 'utf8'); fs.unlinkSync(process.env.SAYLA_CMD); } catch (e) { return; }
    c.split(/\r?\n/).forEach((l) => { const m = l.trim().split(' '); if (m[0] === 'size' && win) { win.setSize(+m[1], +m[2]); console.log('[size] ' + win.getSize().join('x')); } if (m[0] === 'close' && win) win.close(); if (m[0] === 'state') console.log('[state] window ' + (win ? (win.isVisible() ? 'visible' : 'hidden') : 'none') + ' | tray ' + (tray ? 'yes' : 'no')); }); }, 200);

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin' && (quitting || !tray)) app.quit(); });
