/* eslint-disable @typescript-eslint/no-require-imports -- Electron standalone fixtures and sandbox preload use CommonJS entry points. */
const { app, BrowserWindow, clipboard, session, powerSaveBlocker } = require('electron');
const path = require('node:path');

let win, awakeBlocker;
const report = (name, detail = {}) =>
  process.stderr.write(`DF_TARGET_EVENT:${JSON.stringify({ at: Date.now(), name, ...detail })}\n`);
app.on('before-quit', () => report('before-quit'));
app.on('will-quit', () => {
  if (awakeBlocker !== undefined) powerSaveBlocker.stop(awakeBlocker);
  report('will-quit');
});
app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'));

const ready = app.whenReady().then(async () => {
  awakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
  session.defaultSession.spellCheckerEnabled = false;
  app.setAccessibilitySupportEnabled(true);
  win = new BrowserWindow({
    width: 520,
    height: 360,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'input-target-preload.cjs'),
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  win.on('unresponsive', () => report('unresponsive'));
  win.on('responsive', () => report('responsive'));
  win.on('close', () => report('window-close'));
  win.on('closed', () => report('window-closed'));
  win.webContents.on('render-process-gone', (_event, detail) => report('renderer-gone', detail));
  await win.loadURL(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(
        '<title>InjectTarget</title><p>Pressay visible context fixture</p><textarea id="t" autofocus spellcheck="false" style="width:96%;height:60%;font-size:16px">Pressay input context fixture</textarea><input type="password" value="PRESSAY_PASSWORD_EXCLUDED" /><button id="b">b</button>' +
          '<script>window.__focusFlip=false;document.addEventListener("keydown",(e)=>{if(window.__focusFlip&&e.metaKey&&e.key.toLowerCase()==="v"){document.getElementById("b").focus();document.getElementById("t").focus();}},true);</script>',
      ),
  );
  process.send({ event: 'ready' });
});
ready.catch((error) => {
  report('startup-failed', { message: error.message });
  app.exit(1);
});

process.on('message', async ({ id, method, value }) => {
  try {
    await ready;
    report('command-start', { method });
    let result;
    if (method === 'state')
      result = {
        hidden: app.isHidden(),
        visible: win.isVisible(),
        focused: win.isFocused(),
        inspectorActive: require('node:inspector').url() !== undefined,
        debuggingActive: app.commandLine.hasSwitch('remote-debugging-port'),
        spellcheckEnabled: win.webContents.session.isSpellCheckerEnabled(),
        suspensionBlocked: powerSaveBlocker.isStarted(awakeBlocker),
      };
    else if (method === 'show') win.showInactive();
    else if (method === 'focus-window') {
      win.focus();
      win.webContents.focus();
    } else if (method === 'clipboard-read') result = clipboard.readText();
    else if (method === 'clipboard-write') clipboard.writeText(value);
    else if (method === 'focus-editor')
      result = await win.webContents.executeJavaScript(`(() => {
      const field=document.querySelector('#t');field.focus();field.setSelectionRange(field.value.length,field.value.length);
      return document.activeElement===field&&document.hasFocus();
    })()`);
    else if (method === 'read-input')
      result = await win.webContents.executeJavaScript("document.querySelector('#t').value");
    else if (method === 'reset-input')
      result = await win.webContents.executeJavaScript(`(() => {
      const field=document.querySelector('#t');field.value='';field.focus();window.__focusFlip=${value === true};
      return document.activeElement===field&&document.hasFocus();
    })()`);
    else if (method === 'focus-flip')
      await win.webContents.executeJavaScript(`window.__focusFlip=${value === true}`);
    else if (method === 'busy') {
      let timer, acknowledge;
      const entered = new Promise((resolve, reject) => {
        acknowledge = (_event, facts) => resolve(facts);
        win.webContents.ipc.once('host-probe:busy-entered', acknowledge);
        timer = setTimeout(() => reject(new Error('忙目标未确认进入阻塞')), 5000);
      });
      try {
        await win.webContents.executeJavaScript(`setTimeout(() => {
          window.hostProbeTarget.busyEntered(document.activeElement?.id==='t'&&document.hasFocus());
          const end=performance.now()+2000;while(performance.now()<end){}
        },0);undefined`);
        result = await entered;
      } finally {
        clearTimeout(timer);
        win.webContents.ipc.off('host-probe:busy-entered', acknowledge);
      }
    } else if (method !== 'quit') throw new Error('未知目标探针命令');
    report('command-done', { method });
    process.send({ id, result }, () => {
      if (method === 'quit') app.quit();
    });
  } catch (error) {
    process.send({ id, error: error.message });
  }
});
app.on('window-all-closed', () => {
  report('window-all-closed');
  app.quit();
});
