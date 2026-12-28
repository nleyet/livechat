'use strict';

// Lance l'appli avec sa porte de test (`src/test_port.rs`) et la pilote.
const { execFileSync, spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const DEFAULT = path.join(__dirname, '..', '..', 'target', 'debug', process.platform === 'win32' ? 'livechat.exe' : 'livechat');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(label, check, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return console.log(`  ok  ${label}`);
    await sleep(50);
  }
  throw new Error(`Délai dépassé : ${label}`);
}

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function request(port, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const headers = { 'content-length': Buffer.byteLength(data) };
    const req = http.request({ port, host: '127.0.0.1', method: 'POST', headers, timeout: 5000 }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve(JSON.parse(text)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error("l'appli ne répond plus")));
    req.end(data);
  });
}

/** Une fenêtre de l'appli, avec les quelques gestes dont les tests ont besoin. */
class Page {
  #ask;
  #window;

  constructor(ask, window) {
    this.#ask = ask;
    this.#window = window;
  }

  evaluate(fn, argument) {
    return this.#ask({ do: 'eval', window: this.#window, script: `(${fn})(${JSON.stringify(argument ?? null)})` });
  }

  /** Appelle une action de l'appli et attend sa réponse. */
  async call(name, argument) {
    await this.evaluate(({ name: n, argument: a }) => {
      window.answer = null;
      window.livechat[n](a).then((value) => { window.answer = [value]; });
    }, { name, argument });
    for (let i = 0; i < 200; i++) {
      const answer = await this.evaluate(() => window.answer);
      if (answer) return answer[0];
      await sleep(20);
    }
    throw new Error(`pas de réponse à ${name}`);
  }

  click(selector) {
    return this.evaluate((s) => document.querySelector(s).click(), selector);
  }

  fill(selector, value) {
    return this.evaluate(({ s, v }) => { document.querySelector(s).value = v; }, { s: selector, v: value });
  }

  async selectOption(selector, value) {
    await until(`choix ${selector}`, () => this.evaluate(({ s, v }) => {
      const select = document.querySelector(s);
      if (![...select.options].some((o) => o.value === v)) return false;
      select.value = v;
      select.dispatchEvent(new Event('change'));
      return true;
    }, { s: selector, v: value }));
  }

  check(selector) {
    return this.click(selector);
  }

  uncheck(selector) {
    return this.click(selector);
  }

  textContent(selector) {
    return this.evaluate((s) => document.querySelector(s)?.textContent ?? '', selector);
  }

  isVisible(selector) {
    return this.evaluate((s) => document.querySelector(s).checkVisibility(), selector);
  }

  count(selector) {
    return this.evaluate((s) => document.querySelectorAll(s).length, selector);
  }

  close() {
    return this.#ask({ do: 'close', window: this.#window });
  }
}

async function launch(env, ...args) {
  const port = await freePort();
  const child = spawn(process.env.LIVECHAT_EXE ?? DEFAULT, args, {
    env: { ...process.env, ...env, LIVECHAT_TEST_PORT: String(port) },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const ask = (body) => request(port, body);
  await until('appli lancée', () => ask({ do: 'windows' }).then(() => true, () => false), 20_000);
  return {
    ask,
    page: (window) => new Page(ask, window),
    windows: () => ask({ do: 'windows' }),
    /** Arrêt brutal, comme un plantage. */
    async crash() {
      child.kill('SIGKILL');
      await exited;
    },
    async quit() {
      if (child.exitCode !== null) return;
      await ask({ do: 'quit' }).catch(() => {});
      const late = await Promise.race([exited, sleep(8000).then(() => 'trop tard')]);
      if (late !== 'trop tard') return;
      child.kill('SIGKILL');
      throw new Error("L'appli ne se ferme pas");
    },
  };
}

/** Clic avec la vraie souris, appuyée aussi longtemps que par une personne. */
function realClick({ x, y }) {
  if (process.platform !== 'win32') {
    execFileSync('xdotool', ['mousemove', x, y, 'sleep', '0.1', 'mousedown', '1', 'sleep', '0.15', 'mouseup', '1']);
    return;
  }
  const script = `Add-Type -Name Mouse -Namespace Test -MemberDefinition '
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, System.IntPtr extra);'
    [void][Test.Mouse]::SetProcessDPIAware()
    [void][Test.Mouse]::SetCursorPos(${x}, ${y})
    Start-Sleep -Milliseconds 100
    [Test.Mouse]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 150
    [Test.Mouse]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)`;
  execFileSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'inherit' });
}

/** Vraies touches du clavier, par exemple `ctrl+shift+F9`. */
function realKeys(keys) {
  if (process.platform !== 'win32') return execFileSync('xdotool', ['key', keys]);
  const codes = { ctrl: 0x11, shift: 0x10, alt: 0x12, F8: 0x77, F9: 0x78, F10: 0x79 };
  const list = keys.split('+').map((key) => codes[key]);
  const events = [...list.map((c) => `[Test.Keys]::keybd_event(${c}, 0, 0, [UIntPtr]::Zero)`), 'Start-Sleep -Milliseconds 60',
    ...list.reverse().map((c) => `[Test.Keys]::keybd_event(${c}, 0, 2, [UIntPtr]::Zero)`)];
  const script = `Add-Type -Name Keys -Namespace Test -MemberDefinition '
    [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);'
    ${events.join('\n')}`;
  execFileSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'inherit' });
}

/** Photo de l'écran entier (Linux seulement). */
function screenshot(file) {
  if (process.platform !== 'linux') return;
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-i', process.env.DISPLAY, '-frames:v', '1', file]);
}

module.exports = { launch, realClick, realKeys, screenshot, sleep, until };
