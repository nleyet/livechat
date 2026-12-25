'use strict';
// Vraie souris Windows (SetCursorPos + mouse_event) sur la vraie appli.
const { _electron: electron } = require('playwright-core');
const { spawn } = require('node:child_process');
const { startFakeDiscord } = require('../test/e2e/fake-discord');
const { encodeInvite } = require('../src/main/config');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = spawn('powershell', ['-NoProfile', '-Command', '-'], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = ''; ps.stdout.on('data', (d) => (buf += d));
let n = 0;
async function run(cmd) { const k = `#${++n}#`; ps.stdin.write(`${cmd}\nWrite-Output '${k}'\n`); const end = Date.now() + 20000; while (!buf.includes(k)) { if (Date.now() > end) throw Error('ps ' + buf); await sleep(20); } const out = buf.slice(0, buf.indexOf(k)).trim(); buf = buf.slice(buf.indexOf(k) + k.length); return out; }
const CS = `using System;using System.Text;using System.Runtime.InteropServices;public class M{[StructLayout(LayoutKind.Sequential)]public struct P{public int X,Y;}
[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();[DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);[DllImport("user32.dll")]public static extern bool GetCursorPos(out P p);
[DllImport("user32.dll")]public static extern void mouse_event(uint f,int x,int y,uint d,IntPtr e);[DllImport("user32.dll")]public static extern IntPtr WindowFromPoint(P p);
[DllImport("user32.dll")]public static extern int GetWindowLong(IntPtr h,int i);[DllImport("user32.dll")]public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);[DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);[DllImport("user32.dll")]public static extern IntPtr GetAncestor(IntPtr h,uint f);
public static string At(){P p;GetCursorPos(out p);var h=WindowFromPoint(p);var r=GetAncestor(h,2);var a=new StringBuilder(99);var b=new StringBuilder(99);GetWindowText(r,a,99);GetClassName(h,b,99);return p.X+","+p.Y+" sous="+a+"/"+b+" ex="+GetWindowLong(r,-20).ToString("X");}
public static void Click(){mouse_event(2,0,0,0,IntPtr.Zero);System.Threading.Thread.Sleep(60);mouse_event(4,0,0,0,IntPtr.Zero);}}`.replace(/\n/g, '');
async function scenario(name, args) {
  console.log(`\n=== ${name}`);
  const file = (n, type) => ({ type, body: fs.readFileSync(path.join(__dirname, '../test/e2e/fixtures', n)) });
  const discord = await startFakeDiscord({ '/tall.mp4': file('tall.mp4', 'video/mp4'), '/large.mp4': file('large.mp4', 'video/mp4'), '/chanson.mp3': file('chanson.mp3', 'audio/mpeg') });
  const app = await electron.launch({ executablePath: require('electron'), args: [process.env.APP || path.join(__dirname, '..'), ...args], env: { ...process.env, LIVECHAT_TEST_API: discord.api, LIVECHAT_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'souris-')) } });
  const page = async (t) => { for (;;) { const w = app.windows().find((x) => x.url().includes(t)); if (w) return w; await sleep(50); } };
  const overlay = await page('overlay.html'), settings = await page('settings.html');
  await sleep(1500);
  await overlay.evaluate(() => { window.ev = []; for (const t of ['pointermove', 'pointerdown', 'pointerup', 'click']) addEventListener(t, (e) => ev.at(-1) !== `${t} ${e.target.id}` && ev.push(`${t} ${e.target.id}`), true); });
  await app.evaluate(({ BrowserWindow, ipcMain }) => { const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('overlay.html')); global.log = []; const o = w.setIgnoreMouseEvents.bind(w); w.setIgnoreMouseEvents = (...a) => { global.log.push('ignore ' + a); o(...a); }; ipcMain.on('done', () => global.log.push('done')); });
  const scale = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor);
  const where = async (sel) => { const r = await overlay.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, sel); const b = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('overlay.html')).getBounds()); return [Math.round((b.x + r[0]) * scale), Math.round((b.y + r[1]) * scale)]; };
  const whereSkip = async () => { const r = await overlay.evaluate(() => { const r = document.querySelector('#card').getBoundingClientRect(); return [r.right - 40, r.y + 24]; }); const b = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('overlay.html')).getBounds()); return [Math.round((b.x + r[0]) * scale), Math.round((b.y + r[1]) * scale)]; };
  console.log(await app.evaluate(({ app: a }) => JSON.stringify(a.getGPUFeatureStatus())));
  const state = async (label) => console.log(label, await run('[M]::At()'), '|', await overlay.evaluate(() => JSON.stringify({ cls: document.querySelector('#card').className, hid: document.querySelector('#card').hidden, ev })), await app.evaluate(({ screen }) => JSON.stringify([screen.getCursorScreenPoint(), global.log])));
  console.log('scale', scale);
  await settings.evaluate((c) => window.livechat.connect(c), encodeInvite({ token: 'a.b.c', guildId: discord.GUILD, channelId: discord.CHANNEL }));
  await sleep(1500); await settings.close();
  const att = (n, content_type) => ({ filename: n, content_type, url: `${discord.origin}/${n}` });
  const tall = { attachments: [att('tall.mp4', 'video/mp4'), att('tall.mp4', 'video/mp4')] };
  const tests = { fichier: tall, 'fichier, 2e fois': tall };
  for (const [label, msg] of Object.entries(tests)) {
    await run('[void][M]::SetCursorPos(5,5)');
    await overlay.evaluate(() => { ev.length = 0; }); await app.evaluate(() => { global.log.length = 0; });
    discord.post(msg);
    let up = false; for (let i = 0; i < 60 && !up; i++) { await sleep(100); up = await overlay.evaluate(() => !document.querySelector('#card').hidden && !document.querySelector('#card').className.includes('loading')); }
    console.log(`--- ${label} affiché=${up}`); if (!up) continue; await sleep(600);
    const m = await where('#media'); await run(`[void][M]::SetCursorPos(${m})`); await sleep(300); await state('media ');
    const s = await whereSkip(); await run(`[void][M]::SetCursorPos(${s})`); await sleep(250); await run(`[void][M]::SetCursorPos(${s[0] + 2},${s[1]})`); await sleep(60); await state('bouton');
    await run('[M]::Click()'); await sleep(300); await state('clic  ');
    for (let i = 0; i < 40 && await overlay.evaluate(() => !document.querySelector('#card').hidden); i++) { await run('[M]::Click()'); await sleep(200); }
  }
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
}
(async () => {
  await run(`Add-Type -TypeDefinition '${CS}'`); await run('[void][M]::SetProcessDPIAware()');
  for (const [n, a] of [['CPU', []], ['GPU', ['--ignore-gpu-blocklist', '--use-angle=d3d11-warp', '--enable-gpu-rasterization']]]) await scenario(n, a).catch((e) => console.log('ECHEC', e.message));
  process.exit(0);
})();
