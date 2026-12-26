'use strict';

// Vérifie de vrais liens contre les vrais sites (à lancer à la main : ils changent
// et peuvent bloquer les serveurs de GitHub).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFakeDiscord } = require('./fake-discord');
const { launch, sleep, until } = require('./driver');

const LINKS = {
  'tweet avec vidéo': 'https://twitter.com/captainamerica/status/719944021058060289',
  'tweet avec photo': 'https://x.com/Interior/status/463440424141459456',
  YouTube: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
  TikTok: 'https://www.tiktok.com/@patroxofficial/video/6742501081818877190',
  'Instagram, Reel': 'https://www.instagram.com/reel/Chunk8-jurw/',
  'Instagram, photo': 'https://www.instagram.com/p/tsxp1hhQTG/',
};

(async () => {
  const discord = await startFakeDiscord({});
  const tiktokPlayer = process.argv.includes('--lecteur-tiktok');
  const app = await launch({
    LIVECHAT_TEST_API: discord.api,
    LIVECHAT_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'livechat-live-')),
    ...(tiktokPlayer && { LIVECHAT_TEST_NO_FILE: '1' }),
  });
  const settings = app.page('settings');
  const overlay = app.page('overlay');
  await until('réglages ouverts', () => settings.textContent('#status'), 20_000);
  const code = `livechat-${Buffer.from(JSON.stringify(['a.b.c', discord.GUILD, discord.CHANNEL])).toString('base64url')}`;
  await settings.call('connect', code);
  await settings.call('update', { volume: 35, imageSeconds: 5 });
  await until('écoute du salon', async () => /Écoute/.test(await settings.textContent('#status')));

  let failures = 0;
  const links = tiktokPlayer ? { 'TikTok, lecteur officiel': LINKS.TikTok } : LINKS;
  for (const [name, url] of Object.entries(links)) {
    discord.post({ content: url });
    let result = null;
    let log = [];
    for (let i = 0; i < 60 && !result; i++) {
      await sleep(250);
      const seen = await overlay.evaluate(() => {
        if (!window.log) {
          window.log = [];
          addEventListener('message', (e) => window.log.push(JSON.stringify(e.data).slice(0, 160)));
        }
        const video = document.querySelector('#media video');
        const image = document.querySelector('#media img');
        const frame = document.querySelector('#media iframe');
        const done = Number(/scaleX\((.*)\)/.exec(document.querySelector('#progress').style.transform)?.[1]);
        let result = null;
        if (video?.currentTime > 0.5) result = { video: `${video.videoWidth}x${video.videoHeight}`, volume: video.volume };
        else if (image?.naturalWidth) result = { image: `${image.naturalWidth}x${image.naturalHeight}` };
        else if (frame && done > 0.02) result = { player: frame.src.slice(0, 60), done };
        return { result, log: window.log };
      });
      ({ result, log } = seen ?? { result, log });
    }
    console.log(`${result ? 'ok   ' : 'ÉCHEC'} ${name} ${JSON.stringify(result)} ${JSON.stringify((await overlay.textContent('#header')).replace(/\s+/g, ' '))}`);
    if (!result) {
      failures += 1;
      console.log(log.slice(0, 20).map((l) => `      ${l}`).join('\n'));
    }
    await overlay.evaluate(() => { window.log = window.log && []; });
    while ((await settings.call('state')).playing) await settings.call('skip');
    await sleep(500);
  }
  await app.quit();
  process.exit(failures ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
