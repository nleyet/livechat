'use strict';

// Sous Windows : installe la dernière version 1.x, la laisse se mettre à jour vers
// l'installeur donné, servi en local, puis refait une mise à jour de 2.x à 2.x.
// Usage : node test/e2e/update.js ancien-installeur.exe dossier-avec-latest.yml
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const WebSocket = require('ws');
const { sleep, until } = require('./driver');

const [oldInstaller, next] = process.argv.slice(2);
const VERSION = /^version: (.*)$/m.exec(fs.readFileSync(path.join(next, 'latest.yml'), 'utf8'))[1];
const LOCAL = process.env.LOCALAPPDATA;
const OLD = path.join(LOCAL, 'Programs', 'livechat', 'LiveChat.exe');
const NEW = path.join(LOCAL, 'LiveChat', 'LiveChat.exe');
const DATA = path.join(process.env.APPDATA, 'LiveChat');
const PORT = 9333;

function powershell(command) {
  return execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim();
}
const pids = (exe) => powershell(`(Get-CimInstance Win32_Process | Where-Object ExecutablePath -eq '${exe}').ProcessId -join ','`);
const kill = async (exe) => {
  powershell(`Get-CimInstance Win32_Process | Where-Object ExecutablePath -eq '${exe}' | ForEach-Object { Stop-Process -Force -Id $_.ProcessId }`);
  await until('appli arrêtée', () => pids(exe) === '', 20_000);
  await sleep(1500); // le moteur du navigateur se ferme un peu après
};

/** Mémoire privée de l'appli et de tous les processus qu'elle a lancés. */
function memory(exe) {
  return powershell(`
    $all = Get-CimInstance Win32_Process
    $ids = @(($all | Where-Object ExecutablePath -eq '${exe}').ProcessId)
    do { $before = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId }).ProcessId | Select-Object -Unique) } while ($ids.Count -ne $before)
    $sum = (Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess } | Measure-Object WorkingSetPrivate -Sum).Sum
    "$([math]::Round($sum / 1MB)) Mo, $($ids.Count) processus"`);
}

/** Exécute du code dans la page des réglages, par le port de débogage de Chromium. */
async function inSettings(script) {
  const pages = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => []);
  const page = pages.find((p) => p.url.includes('settings.html'));
  if (!page) return undefined;
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => socket.on('open', resolve).on('error', reject));
  const answer = new Promise((resolve) => socket.on('message', (data) => resolve(JSON.parse(data))));
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: script, awaitPromise: true, returnByValue: true } }));
  const { result } = await Promise.race([answer, sleep(8000).then(() => ({}))]);
  socket.close();
  return result?.result?.value;
}
/** Noms affichés par Windows dans les applications installées. */
const UNINSTALL = 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall';
const installed = () => powershell(`(Get-ItemProperty '${UNINSTALL}/*' | Where-Object DisplayName -like 'LiveChat*').DisplayName -join ','`);
const state = () => inSettings('window.livechat.state()');

function start(exe, env = {}, ...args) {
  const port = `--remote-debugging-port=${PORT}`;
  const child = spawn(exe, exe === OLD ? [port, ...args] : args, {
    detached: true, stdio: 'ignore', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: port, ...env },
  });
  child.unref();
}

(async () => {
  let version = '1.0.0'; // rien de neuf pour l'instant
  const server = http.createServer((req, res) => {
    console.log(`  demandé : ${req.url}`);
    const file = path.join(next, path.basename(decodeURIComponent(req.url.split('?')[0])));
    if (!fs.existsSync(file)) {
      res.statusCode = 404;
      return res.end();
    }
    if (file.endsWith('.yml')) return res.end(fs.readFileSync(file, 'utf8').replace(/^version: .*/m, `version: ${version}`));
    res.setHeader('content-length', fs.statSync(file).size);
    return fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const feed = `http://127.0.0.1:${server.address().port}`;

  console.log('De la 1.x à la 2.x');
  execFileSync(oldInstaller, ['/S']);
  await until('ancienne version installée', () => fs.existsSync(OLD), 60_000);
  await kill(OLD);
  // Sans quoi elle irait tout de suite chercher la vraie dernière version sur GitHub.
  fs.writeFileSync(path.join(path.dirname(OLD), 'resources', 'app-update.yml'), `provider: generic\nurl: ${feed}\nupdaterCacheDirName: livechat-updater\n`);
  start(OLD);
  await until('ancienne version ouverte', state, 30_000);
  await inSettings(`(async () => {
    await window.livechat.connect('fausse.cle.de.test');
    await window.livechat.update({ volume: 12, corner: 'top-left', autostart: true });
  })()`);
  await sleep(12_000); // Electron n'écrit qu'après coup la clé qui protège celle du bot
  await kill(OLD);
  start(OLD, {}, '--hidden');
  await sleep(12_000);
  console.log(`  mémoire de l'ancienne version en fond : ${memory(OLD)}`);
  await kill(OLD);
  version = VERSION;
  start(OLD, {}, '--hidden');
  await until('nouvelle version installée', () => fs.existsSync(NEW), 120_000);
  await until('nouvelle version lancée toute seule', () => pids(NEW) !== '', 60_000);
  await until('ancienne version désinstallée', () => !fs.existsSync(OLD), 30_000);
  await sleep(3000);
  assert.equal(fs.existsSync(path.join(DATA, 'Local State')), false, "les fichiers d'Electron doivent partir");
  const shortcuts = powershell(`$s = New-Object -ComObject WScript.Shell
    Get-ChildItem "$env:APPDATA/Microsoft/Windows/Start Menu","$([Environment]::GetFolderPath('Desktop'))" -Recurse -Filter LiveChat.lnk | ForEach-Object { $s.CreateShortcut($_.FullName).TargetPath }`);
  assert.ok(shortcuts && shortcuts.split(/\r?\n/).every((t) => t.toLowerCase() === NEW.toLowerCase()), `raccourcis : ${shortcuts}`);
  console.log('  ok  raccourcis vers la nouvelle version');
  const autostart = powershell("(Get-Item 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Run').Property -join ','");
  assert.ok(autostart.includes('LiveChat') && !autostart.includes('electron'), `démarrage : ${autostart}`);
  console.log("  ok  lancement au démarrage repris");
  assert.equal(installed(), 'LiveChat', 'une seule fiche dans les applications installées');
  console.log("  ok  une seule fiche dans les applications installées");

  await kill(NEW);
  start(NEW, { LIVECHAT_FEED: feed }, '--hidden');
  await sleep(12_000);
  console.log(`  mémoire de la nouvelle version en fond : ${memory(NEW)}`);
  await kill(NEW);
  start(NEW, { LIVECHAT_FEED: feed });
  await until('réglages ouverts', state, 30_000);
  const after = await state();
  assert.equal(after.app.version, VERSION);
  assert.equal(after.settings.volume, 12);
  assert.equal(after.settings.corner, 'top-left');
  assert.equal(after.hasToken, true, 'la clé du bot doit survivre');
  assert.equal((JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8'))).token.startsWith('2:'), true);
  console.log('  ok  réglages et clé du bot conservés');
  await inSettings('window.livechat.test().then(() => true)');
  await sleep(4000);
  console.log(`  mémoire de la nouvelle version en lecture : ${memory(NEW)}`);
  await until('à jour', async () => (await state()).app.update === 'current', 30_000);

  console.log('De la 2.x à la 2.x, avec le bouton');
  version = '99.0.0';
  // Fiche fantôme laissée par le passage à la 2.0 ou à la 2.1.
  powershell(`New-Item '${UNINSTALL}/85a5f250-ea0e-52dc-a592-4114def2e17d' | New-ItemProperty -Name DisplayName -Value 'LiveChat 1.5.1'`);
  assert.equal(installed().split(',').length, 2);
  const before = pids(NEW);
  await inSettings("document.querySelector('#update-app').click()");
  await until('ancienne copie fermée', () => !pids(NEW).split(',').includes(before), 90_000);
  await until('relancée toute seule', () => pids(NEW) !== '', 90_000);
  await until('réglages rouverts', () =>
    powershell("@(Get-Process LiveChat -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -eq 'LiveChat').Count") !== '0', 30_000);
  assert.equal(installed(), 'LiveChat', 'la fiche fantôme doit partir');
  console.log('  ok  fiche fantôme effacée');
  await kill(NEW);
  console.log('Tout est bon.');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  console.error(powershell("Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -match 'livechat' -or $_.Name -match '^(LiveChat|Un)' } | ForEach-Object { \"$($_.ProcessId) $($_.ExecutablePath) $($_.CommandLine)\" }"));
  for (const folder of [path.dirname(OLD), path.dirname(NEW), path.join(LOCAL, 'livechat-updater', 'pending'), DATA]) {
    console.error(folder, fs.existsSync(folder) ? fs.readdirSync(folder).join(', ') : '(absent)');
  }
  process.exit(1);
});
