'use strict';

// Lance la vraie appli face à un faux Discord local et vérifie ce qui s'affiche.
// cargo build --features test-port, puis : node test/e2e/run.js [programme]
// Sous Linux sans écran : xvfb-run -a -s "-screen 0 1920x1080x24" node test/e2e/run.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFakeDiscord } = require('./fake-discord');
const { launch, realClick, realKeys, screenshot, sleep, until } = require('./driver');

const ROOT = path.join(__dirname, '..', '..');
const shots = process.env.SHOTS_DIR;

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'livechat-e2e-'));
  const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));
  // Faux lecteurs qui parlent le même protocole que YouTube et TikTok.
  const embed = (script) => ({ type: 'text/html', body: Buffer.from(`<video src="/tall.mp4" muted></video><script>
    const v = document.querySelector('video'); const say = (m) => parent.postMessage(m, '*');
    const calls = { push: (test) => say({ test }) }; ${script}</script>`) });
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
    '/icon.png': { type: 'image/png', body: fs.readFileSync(path.join(ROOT, 'ui/icon.png')) },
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

  /** Un message par vidéo. */
  const postEach = (...names) => names.forEach((name) => discord.post({ attachments: [file(name, 'video/mp4')] }));

  const env = { LIVECHAT_TEST_API: discord.api, LIVECHAT_TEST_LINKS: `${discord.origin}/links`, LIVECHAT_USER_DATA: path.join(work, 'data') };
  let app = await launch(env);
  try {
    const overlay = app.page('overlay');
    let settings = app.page('settings');
    const shot = (name) => shots && screenshot(path.join(shots, `${name}.png`));
    const update = (patch) => settings.call('update', patch);
    const visible = async () => (await app.windows()).overlay?.visible ?? false;
    const video = () => overlay.evaluate(() => {
      const v = document.querySelector('#media video');
      return v && { src: v.src, volume: v.volume, time: v.currentTime, muted: v.muted };
    });

    console.log('Connexion');
    await until('réglages ouverts', async () => /Non connecté/.test(await settings.textContent('#status')), 20_000);
    await shot('1-connexion');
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
    await until('salons listés', async () => (await settings.count('#channel option')) === 3);
    await settings.selectOption('#channel', discord.CHANNEL);
    await until('écoute du salon', async () => /Écoute #livechat/.test(await settings.textContent('#status')));
    await shot('2-connecte');

    console.log('Lecture');
    await update({ volume: 35 });
    discord.post({ channel: discord.OTHER, attachments: [file('tall.mp4', 'video/mp4')] });
    await sleep(500);
    assert.equal(await video(), null, "un autre salon ne doit rien afficher");
    discord.post({ content: 'juste du texte' });
    await sleep(500);
    assert.equal(await visible(), false, 'pas de texte seul par défaut');
    discord.post({ content: 'mdr regardez ça', attachments: [file('large.mp4', 'video/mp4')] });
    discord.post({ attachments: [file('icon.png', 'image/png')] });
    await until('vidéo en lecture, au volume réglé', async () => {
      const v = await video();
      return v?.time > 0.1 && Math.abs(v.volume - 0.35) < 0.01 && !v.muted;
    });
    assert.equal(await visible(), true);
    assert.equal(await overlay.textContent('#author'), 'Bobby');
    const origin = () => overlay.textContent('#origin');
    assert.equal(await origin(), 'Envoyé sur Discord');
    assert.equal(await overlay.textContent('#waiting'), '1 en attente');
    const progress = () => overlay.evaluate(() => Number(/scaleX\((.*)\)/.exec(document.querySelector('#progress').style.transform)?.[1]));
    await until('barre de progression', async () => (await progress()) > 0.4);
    const time = await overlay.evaluate(() => {
      const { currentTime, duration } = document.querySelector('#media video');
      return { left: duration - currentTime, shown: document.querySelector('#left').textContent };
    });
    assert.match(time.shown, /^-0:\d\d$/);
    assert.ok(Math.abs(Number(time.shown.slice(3)) - time.left) < 0.7, `temps restant : ${JSON.stringify(time)}`);
    await shot('3-video');
    await update({ volume: 80, imageSeconds: 1 });
    await until('volume modifié en direct', async () => Math.abs((await video())?.volume - 0.8) < 0.01);
    await until('photo après la vidéo', () => overlay.evaluate(() => document.querySelector('#media img')?.naturalWidth > 0));
    await until('fenêtre cachée à la fin', async () => !(await visible()));

    console.log('Bots, webhooks et messages privés');
    const robot = { id: '100000000000000009', username: 'robot', discriminator: '0', avatar: null, bot: true };
    const from = (name) => async () => (await video())?.time > 0.1 && (await overlay.textContent('#author')) === name;
    const clip = [file('tall.mp4', 'video/mp4')];
    const pass = async () => {
      await settings.click('#skip');
      await until('passé', async () => !(await visible()));
    };
    discord.post({ attachments: clip, author: robot, member: undefined });
    await until('vidéo postée par un bot', from('robot'));
    await pass();
    discord.post({ attachments: clip, author: { ...robot, username: 'crochet' }, member: undefined, webhook_id: robot.id });
    await until('vidéo postée par un webhook', from('crochet'));
    await pass();
    discord.post({ attachments: clip, type: 7 });
    discord.postPrivate({ attachments: clip, author: discord.STRANGER });
    discord.postPrivate({ attachments: clip, author: discord.BOT });
    await sleep(700);
    assert.equal(await visible(), false, 'ni annonce de Discord, ni inconnu, ni message privé écrit par le bot');
    discord.postPrivate({ attachments: clip });
    await until('vidéo envoyée en privé au bot, avec le pseudo du serveur', from('Bobby'));
    await pass();
    discord.postPrivate({ attachments: clip });
    await until('deuxième message privé', from('Bobby'));
    await pass();
    assert.equal(discord.memberRequests.length, 1, 'le membre est demandé une seule fois');

    console.log('Cas limites');
    postEach('broken.mp4', 'tall.mp4');
    await until('vidéo illisible passée', async () => (await video())?.src.endsWith('tall.mp4'));
    await until('vidéo verticale lancée', async () => (await video())?.time > 0.1);
    const box = await overlay.evaluate(() => {
      const r = document.querySelector('#card').getBoundingClientRect();
      const m = document.querySelector('#media').getBoundingClientRect();
      return { ratio: m.width / m.height, top: r.top, right: innerWidth - r.right, bottom: innerHeight - r.bottom };
    });
    assert.ok(Math.abs(box.ratio - 360 / 640) < 0.02, `proportions ${box.ratio}`);
    assert.ok(box.top >= 0 && box.right === 0 && box.bottom === 0, JSON.stringify(box));
    await shot('4-verticale');
    await settings.click('#tab-display');
    await shot('5-affichage');
    await settings.click('#skip');
    await until('passer le média', async () => !(await visible()));

    const id = discord.post({ content: `${discord.origin}/x` });
    discord.post({ id, event: 'MESSAGE_UPDATE', content: 'gif', embeds: [
      { type: 'gifv', url: 'https://tenor.com/x', video: { url: 'https://media.tenor.com/x', proxy_url: `${discord.origin}/tall.mp4` } },
    ] });
    await until('gif ajouté après coup, muet', async () => (await video())?.muted === true);
    assert.equal(await origin(), 'Tenor');
    await until('gif terminé', async () => !(await visible()));

    console.log('Liens');
    // Le lecteur est sur un autre site : il raconte ce qu'il reçoit par message.
    await overlay.evaluate(() => {
      window.calls = [];
      addEventListener('message', ({ data }) => data?.test && window.calls.push(data.test));
    });
    const calls = () => overlay.evaluate(() => window.calls);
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
    assert.equal(await origin(), 'Twitter');
    await shot('9-tweet');
    await settings.click('#skip');
    discord.post({ content: 'https://youtu.be/jNQXAC9IVRw' });
    await until('YouTube : volume réglé avant la lecture', async () => {
      const list = (await calls()).join(' ');
      return /setVolume:35.*playVideo/.test(list);
    });
    assert.equal(await origin(), 'YouTube');
    await until('YouTube : fini tout seul', async () => !(await visible()));
    discord.post({ content: 'https://www.tiktok.com/@bob/video/6718335390845095173' });
    await until('TikTok, lecteur de secours : volume réglé avant le son', async () => (await calls()).some((c) => /^volume:0\.3[45]/.test(c))).catch(async (e) => { console.log(await calls(), await overlay.evaluate(() => document.querySelector('#media').innerHTML)); throw e; });
    await until('TikTok, lecteur de secours : demande de cookies masquée', async () => (await calls()).includes('visible'));
    await shot('8-tiktok');
    await settings.click('#skip');

    await until('TikTok passé', async () => !(await visible()));
    discord.post({ content: 'https://www.tiktok.com/@bob/video/7106594312292453675' });
    await until('TikTok : vidéo lue', async () => (await video())?.time > 0.1);
    assert.equal(await origin(), 'TikTok');
    await settings.click('#skip');
    discord.post({ content: 'https://www.instagram.com/reel/Chunk8-jurw/' });
    await until('Instagram : vidéo et légende', async () =>
      (await video())?.time > 0.1 && (await overlay.textContent('#tweet-handle')) === '@carole' && (await overlay.textContent('#tweet-text')) === 'Un Reel drôle');
    assert.equal(await origin(), 'Instagram');
    await settings.click('#skip');

    await until('Instagram passé', async () => !(await visible()));
    const waiting = () => overlay.textContent('#waiting');
    const both = [file('large.mp4', 'video/mp4'), file('tall.mp4', 'video/mp4')];
    const several = discord.post({ content: 'https://youtu.be/jNQXAC9IVRw https://x.com/bob/status/123', attachments: both });
    await until('un seul média par message, le tweet d’abord', async () => (await video())?.time > 0.1 && (await origin()) === 'Twitter');
    discord.post({ id: several, event: 'MESSAGE_UPDATE', content: '', embeds: [
      { type: 'gifv', url: 'https://tenor.com/z', video: { url: 'https://media.tenor.com/z', proxy_url: `${discord.origin}/tall.mp4` } },
    ] });
    await sleep(500);
    assert.equal(await waiting(), '', 'rien d’autre ne doit attendre');
    await settings.click('#skip');
    await until('tweet passé', async () => !(await visible()));
    delete files['/links/tweet/tweet-result'];
    discord.post({ content: 'https://x.com/bob/status/404', attachments: both });
    await until('tweet introuvable : le premier fichier', async () => (await video())?.src.endsWith('large.mp4') && (await waiting()) === '');
    await settings.click('#skip');

    console.log('Sons');
    discord.post({ content: 'écoutez', attachments: [{ ...file('chanson.mp3', 'audio/mpeg'), title: 'Ma chanson préférée' }] });
    await until('MP3 lu au volume réglé, avec son nom', async () => {
      const v = await video();
      return v?.time > 0.1 && Math.abs(v.volume - 0.35) < 0.01 && !v.muted && (await overlay.textContent('.sound')) === 'Ma chanson préférée.mp3';
    });
    await shot('12-son');
    await until('MP3 fini tout seul', async () => !(await visible()));

    console.log('Bouton au survol');
    // Fausse souris, à une position choisie dans la page.
    const cursor = async (point) => {
      const { x, y, scale } = (await app.windows()).overlay;
      const at = { x: Math.round(x + point.x * scale), y: Math.round(y + point.y * scale) };
      await app.ask({ do: 'cursor', ...at });
      return at;
    };
    const center = (selector) => overlay.evaluate((s) => {
      const { x, y, width, height } = document.querySelector(s).getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }, selector);
    const buttonShown = () => overlay.evaluate(() => getComputedStyle(document.querySelector('#skip')).visibility === 'visible');
    const away = { x: -500, y: -500 };
    await cursor(away);
    postEach('tall.mp4', 'large.mp4');
    await until('vidéo lancée, sans bouton', async () => (await video())?.time > 0.1 && !(await buttonShown()));
    // Plusieurs fois de suite, dans la file puis après une fenêtre cachée.
    for (let turn = 1; turn <= 3; turn++) {
      if (turn > 1) postEach('tall.mp4', 'large.mp4');
      for (const name of ['tall.mp4', 'large.mp4']) {
        await until(`${name} affichée`, async () => (await video())?.src.endsWith(name) && (await video()).time > 0.1);
        // En boucle : seul le clic peut faire passer à la suite.
        await overlay.evaluate(() => { document.querySelector('#media video').loop = true; });
        await cursor(await center('#media'));
        await until('bouton visible au survol', buttonShown);
        if (turn === 1) await shot('11-survol');
        const at = await cursor(await center('#skip'));
        await until('bouton sous la souris', () => overlay.evaluate(() => document.querySelector('#skip').className === 'hover'));
        await sleep(350);
        realClick(at);
        await until(`clic ${turn} sur Passer`, async () => !(await video())?.src.endsWith(name));
      }
    }
    discord.post({ attachments: [file('large.mp4', 'video/mp4')] });
    await until('de retour', async () => (await video())?.time > 0.1);
    await cursor(away);
    await until('souris partie : bouton caché', async () => !(await buttonShown()));
    await until('fini', async () => !(await visible()));

    console.log('Messages sans média');
    await update({ showText: true, imageSeconds: 1 });
    discord.post({ content: 'juste du texte' });
    await until('message affiché', async () => (await visible()) && (await overlay.textContent('#text')) === 'juste du texte');
    await shot('10-texte');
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
    await settings.check('[name="corner"][value="top-left"]');
    await until('aperçu dans le coin choisi', async () => {
      const { visible: shown, x, y, scale } = (await app.windows()).overlay;
      const area = await app.ask({ do: 'area' });
      return shown && x === area.x + 24 * scale && y === area.y + 24 * scale;
    });
    await shot('6-apercu');
    await until('aperçu caché ensuite', async () => !(await visible()));
    await settings.click('#test');
    await until('vidéo de test', async () => (await video())?.time > 0.1);
    await shot('7-test');
    await settings.click('#skip');

    console.log('Raccourcis');
    const notice = () => overlay.evaluate(() => (document.querySelector('#notice').checkVisibility() ? document.querySelector('#notice').textContent.trim() : null));
    const paused = async () => (await settings.call('state')).settings.paused;
    // Sous Linux, Ctrl + Alt + F9 change de console.
    const [held, shown] = process.platform === 'linux' ? ['ctrl+shift', 'Ctrl + Maj'] : ['ctrl+alt', 'Ctrl + Alt'];
    // En boucle : seul le raccourci peut faire passer à la suite.
    const started = async (name) => (await video())?.src.endsWith(name) && overlay.evaluate(() => (document.querySelector('#media video').loop = true));
    const long = () => postEach('large.mp4', 'tall.mp4');
    await until('écran libre', async () => !(await visible()));
    long();
    await until('média lancé', () => started('large.mp4'));
    realKeys(`${held}+F10`);
    await until('le raccourci passe le média', () => started('tall.mp4'));
    realKeys(`${held}+F9`);
    await until('le raccourci met en pause et le dit', async () => (await visible()) && (await notice()) === 'LiveChat en pause' && !(await video()));
    assert.equal(await paused(), true);
    await shot('13-pause');
    await until('petit message parti tout seul', async () => !(await visible()));
    realKeys(`${held}+F9`);
    await until('reprise annoncée', async () => (await visible()) && (await notice()) === 'LiveChat reprend');
    assert.equal(await paused(), false);
    discord.post({ attachments: [file('tall.mp4', 'video/mp4')] });
    await until('un média remplace le petit message', async () => (await video())?.time > 0.1 && (await notice()) === null);
    await settings.click('#skip');

    const row = (command) => `[data-command="${command}"]`;
    const press = (init) => settings.evaluate((i) => dispatchEvent(new KeyboardEvent('keydown', { cancelable: true, ...i })), init);
    const label = (command) => settings.textContent(`${row(command)} button`);
    assert.equal(await label('skip'), `${shown} + F10`);
    await settings.click(`${row('skip')} button`);
    assert.match(await label('skip'), /Appuie/);
    await shot('14-raccourci');
    // Clavier AZERTY : la touche A est à la place du Q américain.
    await press({ key: 'a', code: 'KeyQ', keyCode: 65, ctrlKey: true, altKey: true });
    await until('lettre selon le clavier', async () => (await label('skip')) === 'Ctrl + Alt + A');
    await settings.click(`${row('skip')} button`);
    await press({ key: 'F8', code: 'F8', keyCode: 119 });
    await until('raccourci pour passer changé', async () => (await label('skip')) === 'F8');
    long();
    await until('média lancé', () => started('large.mp4'));
    realKeys(`${held}+F10`);
    await sleep(300);
    assert.ok((await video())?.src.endsWith('large.mp4'), "l'ancien raccourci ne fait plus rien");
    realKeys('F8');
    await until('F8 passe le média', () => started('tall.mp4'));
    await settings.click('#skip');
    const error = () => settings.textContent('#shortcut-error');
    await settings.click(`${row('pause')} button`);
    await press({ key: 'F8', code: 'F8', keyCode: 119 });
    await until('raccourci en double refusé', async () => /sert déjà/.test(await error()) && (await label('pause')) === `${shown} + F9`);
    await settings.click(`${row('pause')} button`);
    await press({ key: 'k', code: 'KeyK', keyCode: 75 });
    await until('lettre seule refusée', async () => /Ajoute Ctrl ou Alt/.test(await error()));
    await shot('15-raccourci-refuse');
    await settings.click(`${row('pause')} button`);
    await press({ key: 'Escape', code: 'Escape', keyCode: 27 });
    await until('Échap annule', async () => (await label('pause')) === `${shown} + F9`);
    await settings.click(`${row('pause')} button.link`);
    await until('raccourci retiré', async () => (await label('pause')) === 'Aucun');
    realKeys(`${held}+F9`);
    await sleep(300);
    assert.equal(await paused(), false, 'un raccourci retiré ne fait plus rien');

    await settings.click('#tab-connection');
    await settings.click('#copy-invite');
    await until('code copié', async () => /Code copié/.test(await settings.textContent('#copy-invite')));
    const code = await settings.call('invite');
    await settings.click('#disconnect');
    await until('déconnecté', async () => /Non connecté/.test(await settings.textContent('#status')));
    await connect(code);
    await until("connexion par code d'invitation", async () => /Écoute #livechat/.test(await settings.textContent('#status')));
    for (const id of ['#guild', '#channel', '#add-server', '#copy-invite']) {
      assert.equal(await settings.isVisible(id), false, `${id} doit être caché à un invité`);
    }
    await shot('12-invite');
    await update({ guest: false, channelId: discord.OTHER });
    assert.equal(await settings.call('copyInvite'), false);
    const locked = await settings.call('state');
    assert.equal(locked.settings.guest, true);
    assert.equal(locked.settings.channelId, discord.CHANNEL);
    console.log("  ok  un invité ne peut ni changer de salon ni inviter");

    console.log('En fond');
    await settings.close();
    discord.drop(1001);
    await sleep(3000);
    discord.post({ attachments: [file('tall.mp4', 'video/mp4')] });
    await until('lecture fenêtre fermée, après une coupure réseau', async () => (await video())?.time > 0.1, 15_000);
    await app.quit();
    console.log('  ok  fermeture en pleine lecture');

    app = await launch(env, '--hidden');
    await sleep(2500);
    assert.deepEqual(Object.keys(await app.windows()), [], 'aucune fenêtre au démarrage caché');
    discord.post({ attachments: [file('large.mp4', 'video/mp4')] });
    const again = app.page('overlay');
    await until('réglages et connexion conservés', () => again.evaluate(() => document.querySelector('#media video')?.currentTime > 0.1));
  } finally {
    await app.quit();
    discord.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().then(
  () => { console.log('Tout est bon.'); process.exit(0); },
  (error) => { console.error(error); process.exit(1); },
);
