'use strict';

// Vérifie de vrais liens contre les vrais sites (à lancer à la main : ils changent
// et peuvent bloquer les serveurs de GitHub).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');
const { startFakeDiscord } = require('./fake-discord');
const { encodeInvite } = require('../../src/main/config');

const ROOT = path.join(__dirname, '..', '..');
const LINKS = {
  'tweet avec vidéo': 'https://twitter.com/captainamerica/status/719944021058060289',
  'tweet avec vidéo (x.com)': 'https://x.com/oshtru/status/1577855540407197696',
  'tweet avec photo': 'https://x.com/Interior/status/463440424141459456',
  YouTube: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
  'YouTube, autre vidéo': 'https://youtu.be/aqz-KE-bpKQ?t=30',
  TikTok: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
  'TikTok, autre vidéo': 'https://www.tiktok.com/@tiktok/video/7106594312292453675',
  'Instagram, Reel': 'https://www.instagram.com/reel/Chunk8-jurw/',
  'Instagram, vidéo': 'https://www.instagram.com/p/fA9uwTtkSN/',
  'Instagram, photo': 'https://www.instagram.com/p/tsxp1hhQTG/',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => {
  console.error('Trop long, abandon.');
  process.exit(1);
}, 150_000);

(async () => {
  const discord = await startFakeDiscord({});
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), ROOT],
    env: { ...process.env, LIVECHAT_TEST_API: discord.api, LIVECHAT_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'livechat-live-')) },
  });
  app.process().stderr.on('data', (d) => /Tweet|Lien/.test(d) && console.log(`      ${d}`.trimEnd()));
  await sleep(3000);
  const settings = app.windows().find((w) => w.url().includes('settings'));
  const overlay = app.windows().find((w) => w.url().includes('overlay.html'));
  await overlay.evaluate(() => {
    window.log = [];
    addEventListener('message', (e) => window.log.push(JSON.stringify(e.data).slice(0, 160)));
  });
  await settings.evaluate((code) => window.livechat.connect(code), encodeInvite({ token: 'a.b.c', guildId: discord.GUILD, channelId: discord.CHANNEL }));
  await settings.evaluate(() => window.livechat.update({ volume: 35 }));
  await sleep(2000);

  let failures = 0;
  let pageText = '';
  for (const [name, url] of Object.entries(LINKS)) {
    await overlay.evaluate(() => (window.log.length = 0));
    discord.post({ content: url });
    let result = null;
    for (let i = 0; i < 60 && !result; i++) {
      await sleep(250);
      result = await app.evaluate(async ({ BrowserWindow }) => {
        const { mainFrame } = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('overlay.html')).webContents;
        const script = `(() => {
          const v = document.querySelector('video'); const i = document.querySelector('#media img');
          if (v && v.currentTime > 0.5) return { video: v.videoWidth + 'x' + v.videoHeight, volume: v.volume, muted: v.muted };
          if (i && i.naturalWidth) return { image: i.naturalWidth + 'x' + i.naturalHeight };
          return null;
        })()`;
        for (const frame of mainFrame.framesInSubtree) {
          const found = await Promise.race([
            frame.executeJavaScript(script).catch(() => null),
            new Promise((r) => setTimeout(r, 1000, null)),
          ]);
          if (found) return found;
        }
        return null;
      });
      const seen = await app.evaluate(({ BrowserWindow }) => {
        const frame = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('overlay.html')).webContents.mainFrame.frames[0];
        if (!frame) return '';
        // Sans limite, la réponse d'un lecteur fermé entre-temps n'arrive jamais.
        const text = frame.executeJavaScript('document.body.innerText.slice(0, 300)').catch(() => '');
        return Promise.race([text, new Promise((r) => setTimeout(r, 1000, ''))]);
      });
      if (seen) pageText = seen;
    }
    const caption = await overlay.textContent('#header');
    console.log(`${result ? 'ok   ' : 'ÉCHEC'} ${name} ${JSON.stringify(result)} ${JSON.stringify(caption)}`);
    if (!result || process.env.VERBOSE) {
      if (!result) failures += 1;
      const log = await overlay.evaluate(() => window.log.slice(0, 25));
      console.log(log.map((l) => `      ${l}`).join('\n'));
      console.log(`      texte du lecteur : ${JSON.stringify(pageText)}`);
    }
    // Un tweet peut contenir plusieurs médias : on vide la file avant la suite.
    while ((await settings.evaluate(() => window.livechat.state())).playing) await settings.evaluate(() => window.livechat.skip());
    pageText = '';
    await sleep(500);
  }
  await app.close();
  process.exit(failures ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
