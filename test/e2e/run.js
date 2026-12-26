'use strict';

// Lance la vraie appli face à un faux Discord local et vérifie ce qui s'affiche.
// Sous Linux : xvfb-run -a npm run test:e2e
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron: electron } = require('playwright-core');
const { startFakeDiscord } = require('./fake-discord');

const ROOT = path.join(__dirname, '..', '..');
const shots = process.env.SHOTS_DIR;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(label, check, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return console.log(`  ok  ${label}`);
    await sleep(50);
  }
  throw new Error(`Délai dépassé : ${label}`);
}

/** Clic avec la vraie souris de Windows, comme quelqu'un devant l'écran. */
function realClick({ x, y }) {
  const script = `Add-Type -Name Mouse -Namespace Test -MemberDefinition '
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, System.IntPtr extra);'
    [void][Test.Mouse]::SetProcessDPIAware()
    [void][Test.Mouse]::SetCursorPos(${x}, ${y})
    Start-Sleep -Milliseconds 100
    [Test.Mouse]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 250
    [Test.Mouse]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)`;
  execFileSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'inherit' });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'livechat-e2e-'));
  const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));
  // Faux lecteurs qui parlent le même protocole que YouTube et TikTok.
  const embed = (script) => ({ type: 'text/html', body: Buffer.from(`<video src="/tall.mp4" muted></video><script>
    const v = document.querySelector('video'); const say = (m) => parent.postMessage(m, '*');
    window.calls = []; ${script}</script>`) });
  const files = {
    '/links/youtube/embed/jNQXAC9IVRw': embed(`let on = false;
      addEventListener('message', (e) => { const m = JSON.parse(e.data);
        if (m.event === 'listening' && !on) { on = true; setTimeout(() => say(JSON.stringify({ event: 'onReady' })), 50); }
        if (m.event === 'command') calls.push(m.func + ':' + m.args);
        if (m.func === 'playVideo') { say(JSON.stringify({ event: 'infoDelivery', info: { playerState: 1 } }));
          setTimeout(() => say(JSON.stringify({ event: 'infoDelivery', info: { playerState: 0 } })), 1500); } });`),
    '/links/tiktok/player/v1/6718335390845095173': embed(`
      addEventListener('message', (e) => { calls.push(e.data.type);
        if (e.data.type === 'unMute') calls.push('volume:' + v.volume); });
      const banner = document.body.appendChild(document.createElement('div'));
      banner.style.cssText = 'position:fixed;inset:0;background:red';
      setInterval(() => { const [x, y] = [innerWidth / 2, innerHeight / 2]; if (document.elementFromPoint(x, y) === v) calls.push('visible'); }, 100);
      onload = () => { say({ type: 'onPlayerReady', 'x-tiktok-player': true });
        setTimeout(() => { v.play(); say({ type: 'onStateChange', value: 1, 'x-tiktok-player': true }); }, 300); };`),
  };
  const discord = await startFakeDiscord(Object.assign(files, {
    '/large.mp4': { type: 'video/mp4', body: fixture('large.mp4') },
    '/tall.mp4': { type: 'video/mp4', body: fixture('tall.mp4') },
    '/chanson.mp3': { type: 'audio/mpeg', body: fixture('chanson.mp3') },
    '/icon.png': { type: 'image/png', body: fs.readFileSync(path.join(ROOT, 'src/assets/icon.png')) },
    '/broken.mp4': { type: 'video/mp4', body: Buffer.from('pas une vidéo') },
  }));
  files['/links/tweet/tweet-result'] = { type: 'application/json', body: Buffer.from(JSON.stringify({
    __typename: 'Tweet', text: `Un tweet drôle. ${'Et vraiment très long, pour voir. '.repeat(8)}https://t.co/x`,
    user: { name: 'Alice', screen_name: 'alice', profile_image_url_https: `${discord.origin}/icon.png` }, mediaDetails: [
      { type: 'video', video_info: { variants: [{ content_type: 'video/mp4', bitrate: 1, url: `${discord.origin}/tall.mp4` }] } },
    ],
  })) };
  files['/links/instagram/p/Chunk8-jurw/'] = { type: 'text/html', body: Buffer.from(`<meta charset="utf-8">
    <meta property="og:title" content="Carole (@carole)"><meta property="og:description" content="❤️ 12  💬 3\n\nUn Reel drôle">
    <meta property="og:video" content="${discord.origin}/links/instagram/offload.mp4">`) };
  files['/links/instagram/offload.mp4'] = { type: 'video/mp4', body: fixture('tall.mp4') };
  files['/links/tiktokFile/generate/video/7106594312292453675'] = { type: 'video/mp4', body: fixture('tall.mp4') };
  const file = (name, type) => ({ filename: name, content_type: type, url: `${discord.origin}/${name}` });

  const launch = async (...extra) => {
    const app = await electron.launch({
      executablePath: require('electron'),
      args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), ROOT, ...extra],
      env: { ...process.env, LIVECHAT_TEST_API: discord.api, LIVECHAT_TEST_LINKS: `${discord.origin}/links`, LIVECHAT_USER_DATA: path.join(work, 'data') },
    });
    const page = async (name) => {
      let found;
      await until(`fenêtre ${name}`, () => (found = app.windows().find((w) => w.url().includes(name))));
      return found;
    };
    return { app, page };
  };

  let { app, page } = await launch();
  try {
    const overlay = await page('overlay.html');
    let settings = await page('settings.html');
    const shot = async (target, name) => shots && target.screenshot({ path: path.join(shots, `${name}.png`) });
    const update = (patch) => settings.evaluate((p) => window.livechat.update(p), patch);
    const visible = () => app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('overlay.html')).isVisible());
    const video = () => overlay.evaluate(() => {
      const v = document.querySelector('#media video');
      return v && { src: v.src, volume: v.volume, time: v.currentTime, muted: v.muted };
    });

    console.log('Connexion');
    await shot(settings, '1-connexion');
    const connect = async (secret) => {
      await settings.fill('#secret', secret);
      await settings.click('#connect-form button');
    };
    await connect('mauvaise.cle.ici');
    await until('clé refusée expliquée', async () => /refuse la clé/.test(await settings.textContent('#problem')));
    await settings.click('#disconnect');
    await connect('sans.intent.actif');
    await until('intent manquant expliqué', async () => /Message Content Intent/.test(await settings.textContent('#problem')));
    await settings.click('#disconnect');
    await connect('bonne.cle.ici');
    await until('connecté', async () => /Choisis un salon/.test(await settings.textContent('#status')));
    await settings.selectOption('#guild', discord.GUILD);
    await until('salons listés', async () => (await settings.locator('#channel option').count()) === 3);
    await settings.selectOption('#channel', discord.CHANNEL);
    await until('écoute du salon', async () => /Écoute #livechat/.test(await settings.textContent('#status')));
    await shot(settings, '2-connecte');

    console.log('Lecture');
    await update({ volume: 35 });
    discord.post({ channel: discord.OTHER, attachments: [file('tall.mp4', 'video/mp4')] });
    await sleep(500);
    assert.equal(await video(), null, "un autre salon ne doit rien afficher");
    discord.post({ attachments: [file('tall.mp4', 'video/mp4')], author: { id: '100000000000000009', username: 'robot', discriminator: '0', avatar: null, bot: true } });
    discord.post({ attachments: [file('tall.mp4', 'video/mp4')], webhook_id: '100000000000000009' });
    discord.post({ content: 'juste du texte' });
    await sleep(500);
    assert.equal(await visible(), false, 'ni bots, ni webhooks, ni texte seul par défaut');
    discord.post({ content: 'mdr regardez ça', attachments: [file('large.mp4', 'video/mp4'), file('icon.png', 'image/png')] });
    await until('vidéo en lecture, au volume réglé', async () => {
      const v = await video();
      return v?.time > 0.1 && Math.abs(v.volume - 0.35) < 0.01 && !v.muted;
    });
    assert.equal(await visible(), true);
    assert.equal(await overlay.textContent('#author'), 'Bobby');
    assert.equal(await overlay.textContent('#waiting'), '1 en attente');
    const progress = () => overlay.evaluate(() => Number(/scaleX\((.*)\)/.exec(document.querySelector('#progress').style.transform)?.[1]));
    await until('barre de progression', async () => (await progress()) > 0.4);
    await shot(overlay, '3-video');
    await update({ volume: 80, imageSeconds: 1 });
    await until('volume modifié en direct', async () => Math.abs((await video())?.volume - 0.8) < 0.01);
    await until('photo après la vidéo', () => overlay.evaluate(() => document.querySelector('#media img')?.naturalWidth > 0));
    await until('fenêtre cachée à la fin', async () => !(await visible()));

    console.log('Cas limites');
    discord.post({ attachments: [file('broken.mp4', 'video/mp4'), file('tall.mp4', 'video/mp4')] });
    await until('vidéo illisible passée', async () => (await video())?.src.endsWith('tall.mp4'));
    await until('vidéo verticale lancée', async () => (await video())?.time > 0.1);
    const box = await overlay.evaluate(() => {
      const r = document.querySelector('#card').getBoundingClientRect();
      const m = document.querySelector('#media').getBoundingClientRect();
      return { ratio: m.width / m.height, top: r.top, right: innerWidth - r.right, bottom: innerHeight - r.bottom };
    });
    assert.ok(Math.abs(box.ratio - 360 / 640) < 0.02, `proportions ${box.ratio}`);
    assert.ok(box.top >= 0 && box.right === 0 && box.bottom === 0, JSON.stringify(box));
    await shot(overlay, '4-verticale');
    await settings.click('#tab-display');
    await shot(settings, '5-affichage');
    await settings.click('#skip');
    await until('passer le média', async () => !(await visible()));

    const id = discord.post({ content: `${discord.origin}/x` });
    discord.post({ id, event: 'MESSAGE_UPDATE', content: 'gif', embeds: [
      { type: 'gifv', url: 'https://tenor.com/x', video: { url: 'https://media.tenor.com/x', proxy_url: `${discord.origin}/tall.mp4` } },
    ] });
    await until('gif ajouté après coup, muet', async () => (await video())?.muted === true);
    await until('gif terminé', async () => !(await visible()));

    console.log('Liens');
    const calls = () => app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('overlay.html'));
      const frame = w.webContents.mainFrame.frames[0];
      // Le lecteur peut être encore vide, ou se fermer avant d'avoir répondu.
      return frame ? Promise.race([
        frame.executeJavaScript('window.calls ?? []'),
        new Promise((r) => setTimeout(r, 1000, [])),
      ]) : [];
    }).catch(() => []);
    await update({ volume: 35 });
    discord.post({ content: 'mon avis https://x.com/bob/status/123' });
    await until('tweet lu, message et tweet séparés', async () =>
      (await video())?.time > 0.1 && (await overlay.textContent('#text')) === 'mon avis'
      && /^Un tweet drôle.*pour voir\.$/.test(await overlay.textContent('#tweet-text'))
      && (await overlay.textContent('#tweet-handle')) === '@alice');
    const fits = () => overlay.evaluate(() => {
      const c = document.querySelector('#card').getBoundingClientRect();
      const h = document.querySelector('#header');
      return { inside: c.top >= 0 && c.bottom <= innerHeight, hidden: h.scrollHeight - h.clientHeight };
    });
    assert.deepEqual(await fits(), { inside: true, hidden: 0 }, 'le long tweet doit tenir en entier');
    await shot(overlay, '9-tweet');
    await settings.click('#skip');
    discord.post({ content: 'https://youtu.be/jNQXAC9IVRw' });
    await until('YouTube : volume réglé avant la lecture', async () => {
      const list = (await calls()).join(' ');
      return /setVolume:35.*playVideo/.test(list);
    });
    await until('YouTube : fini tout seul', async () => !(await visible()));
    discord.post({ content: 'https://www.tiktok.com/@bob/video/6718335390845095173' });
    await until('TikTok, lecteur de secours : volume réglé avant le son', async () => (await calls()).includes('volume:0.35'));
    await until('TikTok, lecteur de secours : demande de cookies masquée', async () => (await calls()).includes('visible'));
    await shot(overlay, '8-tiktok');
    await settings.click('#skip');

    await until('TikTok passé', async () => !(await visible()));
    discord.post({ content: 'https://www.tiktok.com/@bob/video/7106594312292453675' });
    await until('TikTok : vidéo lue', async () => (await video())?.time > 0.1);
    await settings.click('#skip');
    discord.post({ content: 'https://www.instagram.com/reel/Chunk8-jurw/' });
    await until('Instagram : vidéo et légende', async () =>
      (await video())?.time > 0.1 && (await overlay.textContent('#tweet-handle')) === '@carole' && (await overlay.textContent('#tweet-text')) === 'Un Reel drôle');
    await settings.click('#skip');

    console.log('Sons');
    discord.post({ content: 'écoutez', attachments: [{ ...file('chanson.mp3', 'audio/mpeg'), title: 'Ma chanson préférée' }] });
    await until('MP3 lu au volume réglé, avec son nom', async () => {
      const v = await video();
      return v?.time > 0.1 && Math.abs(v.volume - 0.35) < 0.01 && !v.muted && (await overlay.textContent('.sound')) === 'Ma chanson préférée.mp3';
    });
    await shot(overlay, '12-son');
    await until('MP3 fini tout seul', async () => !(await visible()));

    console.log('Bouton au survol');
    const button = await page('skip.html');
    // Remplace la souris par une position choisie, relative à la fenêtre.
    const cursor = (point) => app.evaluate(({ BrowserWindow, screen }, at) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('overlay.html'));
      const { x, y } = w.getBounds();
      screen.getCursorScreenPoint = () => ({ x: x + at.x, y: y + at.y });
    }, point);
    const skipBounds = () => app.evaluate(({ BrowserWindow }) => {
      const find = (name) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(name));
      const [skip, area] = [find('skip.html'), find('overlay.html').getBounds()];
      const { x, y, width, height } = skip.getBounds();
      return skip.isVisible() ? { left: x - area.x, top: y - area.y, right: x - area.x + width, bottom: y - area.y + height } : null;
    });
    const rect = (selector) => overlay.evaluate((s) => {
      const { left, top, right, bottom } = document.querySelector(s).getBoundingClientRect();
      return { left, top, right, bottom };
    }, selector);
    const away = { x: -500, y: -500 };
    await cursor(away);
    discord.post({ attachments: [file('tall.mp4', 'video/mp4'), file('large.mp4', 'video/mp4')] });
    await until('vidéo lancée, sans bouton', async () => (await video())?.time > 0.1 && !(await skipBounds()));
    const media = await rect('#media');
    await cursor({ x: Math.round((media.left + media.right) / 2), y: Math.round((media.top + media.bottom) / 2) });
    await until('bouton visible au survol', skipBounds);
    const [inner, outer] = [await skipBounds(), await rect('#card')];
    assert.ok(inner.left > outer.left && inner.right < outer.right && inner.top > outer.top && inner.bottom < outer.bottom, `bouton hors de la carte : ${JSON.stringify([inner, outer])}`);
    await shot(button, '11-bouton');
    const clickSkip = async () => {
      if (process.platform !== 'win32') return button.click('#skip');
      realClick(await app.evaluate(({ BrowserWindow, screen }) => {
        const { x, y, width, height } = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('skip.html')).getBounds();
        return screen.dipToScreenPoint({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) });
      }));
    };
    // Plusieurs fois de suite, dans la file puis après une fenêtre cachée.
    for (let turn = 1; turn <= 3; turn++) {
      if (turn > 1) discord.post({ attachments: [file('tall.mp4', 'video/mp4'), file('large.mp4', 'video/mp4')] });
      for (const name of ['tall.mp4', 'large.mp4']) {
        await until(`${name} affichée, avec le bouton`, async () => (await video())?.src.endsWith(name) && (await video()).time > 0.1 && Boolean(await skipBounds()));
        // En boucle : seul le clic peut faire passer à la suite.
        await overlay.evaluate(() => { document.querySelector('#media video').loop = true; });
        await clickSkip();
        await until(`clic ${turn} sur Passer`, async () => !(await video())?.src.endsWith(name));
      }
    }
    discord.post({ attachments: [file('large.mp4', 'video/mp4')] });
    await until('bouton de retour', skipBounds);
    await cursor(away);
    await until('souris partie : bouton caché', async () => !(await skipBounds()));
    await until('fini', async () => !(await visible()));

    console.log('Messages sans média');
    await update({ showText: true, imageSeconds: 1 });
    discord.post({ content: 'juste du texte' });
    await until('message affiché', async () => (await visible()) && (await overlay.textContent('#text')) === 'juste du texte');
    await shot(overlay, '10-texte');
    await until('message fini tout seul', async () => !(await visible()));
    const gif = discord.post({ content: `regarde ${discord.origin}/y` });
    discord.post({ id: gif, event: 'MESSAGE_UPDATE', content: 'regarde', embeds: [
      { type: 'gifv', url: 'https://tenor.com/y', video: { url: 'https://media.tenor.com/y', proxy_url: `${discord.origin}/tall.mp4` } },
    ] });
    await until('gif affiché', async () => (await video())?.muted === true);
    await until('gif fini', async () => !(await visible()));
    await sleep(3200);
    assert.equal(await visible(), false, 'le texte du gif ne doit pas repasser tout seul');
    discord.post({ content: 'Un roman. '.repeat(390), attachments: [file('tall.mp4', 'video/mp4')] });
    await until('texte énorme : contenu dans l’écran, défile', async () => {
      const { inside, hidden } = await fits();
      return inside && hidden > 0;
    });
    await settings.click('#skip');
    await update({ showText: false });

    await settings.check('[data-setting="paused"]');
    discord.post({ attachments: [file('tall.mp4', 'video/mp4')] });
    await sleep(500);
    assert.equal(await visible(), false, 'rien ne doit passer en pause');
    await settings.uncheck('[data-setting="paused"]');

    console.log('Réglages');
    await settings.check('[name="corner"][value="top-left"]', { force: true });
    await until('aperçu dans le coin choisi', () => app.evaluate(({ BrowserWindow, screen }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('overlay.html'));
      const { workArea } = screen.getPrimaryDisplay();
      return w.isVisible() && w.getBounds().x === workArea.x + 24 && w.getBounds().y === workArea.y + 24;
    }));
    await shot(overlay, '6-apercu');
    await until('aperçu caché ensuite', async () => !(await visible()));
    await settings.click('#test');
    await until('vidéo de test', async () => (await video())?.time > 0.1);
    await shot(overlay, '7-test');
    await settings.click('#skip');

    await settings.click('#tab-connection');
    await settings.click('#copy-invite');
    await until('code copié', async () => /Code copié/.test(await settings.textContent('#copy-invite')));
    const code = await app.evaluate(({ clipboard }) => clipboard.readText());
    await settings.click('#disconnect');
    await until('déconnecté', async () => /Non connecté/.test(await settings.textContent('#status')));
    await connect(code);
    await until("connexion par code d'invitation", async () => /Écoute #livechat/.test(await settings.textContent('#status')));
    for (const id of ['#guild', '#channel', '#add-server', '#copy-invite']) {
      assert.equal(await settings.isVisible(id), false, `${id} doit être caché à un invité`);
    }
    await shot(settings, '12-invite');
    await update({ guest: false, channelId: discord.OTHER });
    assert.equal(await settings.evaluate(() => window.livechat.copyInvite()), false);
    const locked = await settings.evaluate(() => window.livechat.state());
    assert.equal(locked.settings.guest, true);
    assert.equal(locked.settings.channelId, discord.CHANNEL);
    console.log("  ok  un invité ne peut ni changer de salon ni inviter");

    console.log('En fond');
    await settings.close();
    discord.drop(1001);
    await sleep(3000);
    discord.post({ attachments: [file('tall.mp4', 'video/mp4')] });
    await until('lecture fenêtre fermée, après une coupure réseau', async () => (await video())?.time > 0.1, 15_000);
    // Quitte en pleine lecture, avec une fermeture lente comme sous Windows :
    // une minuterie oubliée y toucherait une fenêtre détruite et bloquerait tout.
    await app.evaluate(({ app: a }) => {
      let delayed = false;
      a.on('will-quit', (event) => {
        if (delayed) return;
        event.preventDefault();
        delayed = true;
        setTimeout(() => a.quit(), 400);
      });
    });
    await Promise.race([app.close(), sleep(10_000).then(() => { throw new Error("L'appli ne se ferme pas en pleine lecture"); })]);
    console.log('  ok  fermeture en pleine lecture');

    ({ app, page } = await launch('--hidden'));
    await page('overlay.html');
    await sleep(2500);
    assert.equal(app.windows().length, 2, 'aucune fenêtre de réglages au démarrage caché');
    discord.post({ attachments: [file('large.mp4', 'video/mp4')] });
    const again = await page('overlay.html');
    await until('réglages et connexion conservés', () => again.evaluate(() => document.querySelector('#media video')?.currentTime > 0.1));
  } finally {
    await app.close().catch(() => {});
    discord.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().then(
  () => { console.log('Tout est bon.'); process.exit(0); },
  (error) => { console.error(error); process.exit(1); },
);
