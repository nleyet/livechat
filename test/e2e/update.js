'use strict';

// Met à jour l'appli installée vers la version du dossier donné, servie en local, et
// vérifie qu'elle se relance seule avec ses réglages. Windows uniquement.
// Usage : node test/e2e/update.js chemin/vers/LiveChat.exe dossier-de-la-nouvelle-version
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const [exe, next] = process.argv.slice(2);
const VERSION = require('../../package.json').version;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(label, check, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return console.log(`  ok  ${label}`);
    await sleep(500);
  }
  throw new Error(`Délai dépassé : ${label}`);
}

function powershell(command) {
  return execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim();
}
const installedVersion = () => {
  try {
    return powershell(`(Get-Item '${exe}' -ErrorAction SilentlyContinue).VersionInfo.ProductVersion`);
  } catch {
    return null; // fichier en cours de remplacement
  }
};
const running = () => powershell('@(Get-Process LiveChat -ErrorAction SilentlyContinue).Count') !== '0';

async function openSettings() {
  const app = await electron.launch({ executablePath: exe });
  let page;
  await until('réglages ouverts', () => (page = app.windows().find((w) => w.url().includes('settings.html'))), 15_000);
  return { app, page };
}
const state = (page) => page.evaluate(() => window.livechat.state());

let fakeNewer = false;

(async () => {
  const server = http.createServer((req, res) => {
    const file = path.join(next, path.basename(decodeURIComponent(req.url.split('?')[0])));
    if (!fs.existsSync(file)) {
      res.statusCode = 404;
      return res.end();
    }
    if (fakeNewer && file.endsWith('latest.yml')) {
      return res.end(fs.readFileSync(file, 'utf8').replace(/^version: .*/m, 'version: 99.0.0'));
    }
    const range = /bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
    const size = fs.statSync(file).size;
    if (!range) {
      res.setHeader('content-length', size);
      return fs.createReadStream(file).pipe(res);
    }
    const [start, end] = [Number(range[1]), Number(range[2])];
    res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // Chaque installation remet l'adresse de GitHub dans ce fichier.
  const useLocalServer = () => fs.writeFileSync(
    path.join(path.dirname(exe), 'resources', 'app-update.yml'),
    `provider: generic\nurl: http://127.0.0.1:${server.address().port}\nupdaterCacheDirName: livechat-updater\n`,
  );
  useLocalServer();

  const { page } = await openSettings();
  await page.evaluate(() => window.livechat.update({ volume: 12, corner: 'top-left' }));
  await page.evaluate(() => window.livechat.connect('fausse.cle.de.test'));
  await until('nouvelle version téléchargée', async () => (await state(page)).app.update === 'ready', 90_000);
  assert.ok(!installedVersion().startsWith(VERSION), "rien ne s'installe tant que les réglages sont ouverts");
  await page.close();
  await until('nouvelle version installée', () => installedVersion()?.startsWith(VERSION), 120_000);
  await until('appli relancée toute seule', running, 60_000);

  powershell('Get-Process LiveChat | Stop-Process -Force');
  await until('appli arrêtée', () => !running(), 20_000);
  const after = await openSettings();
  const { settings, hasToken, app } = await state(after.page);
  assert.equal(app.version, VERSION);
  assert.equal(settings.volume, 12);
  assert.equal(settings.corner, 'top-left');
  assert.equal(hasToken, true, 'la clé du bot doit survivre');
  console.log('  ok  réglages et clé du bot conservés');
  await after.app.close();

  // Le bouton : le même installeur, annoncé comme plus récent. La recherche
  // automatique échoue d'abord, pour que seul le clic lance la mise à jour.
  useLocalServer();
  const feed = path.join(next, 'latest.yml');
  fs.renameSync(feed, `${feed}.off`);
  const last = await openSettings();
  await until('recherche automatique en échec', async () => (await state(last.page)).app.update === 'error', 30_000);
  fs.renameSync(`${feed}.off`, feed);
  fakeNewer = true;
  const oldPid = last.app.process().pid;
  await last.page.click('#tab-display');
  await last.page.click('#update-app');
  await until('ancienne appli fermée', () => powershell(`@(Get-Process -Id ${oldPid} -ErrorAction SilentlyContinue).Count`) === '0', 90_000);
  await until('réglages rouverts après la mise à jour', () =>
    powershell("@(Get-Process LiveChat -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -eq 'LiveChat').Count") !== '0', 90_000);
  powershell('Get-Process LiveChat | Stop-Process -Force');
  await until('appli arrêtée', () => !running(), 20_000);
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
