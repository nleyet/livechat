'use strict';

// Vérifie que l'appli empaquetée démarre et sait lire sa vidéo de test.
// Usage : node test/e2e/packaged.js chemin/vers/LiveChat.exe
const { _electron: electron } = require('playwright-core');

(async () => {
  const app = await electron.launch({ executablePath: process.argv[2] });
  const find = async (name) => {
    for (let i = 0; i < 100; i++) {
      const page = app.windows().find((w) => w.url().includes(name));
      if (page) return page;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Fenêtre introuvable : ${name}`);
  };
  const settings = await find('settings.html');
  const overlay = await find('overlay.html');
  await settings.click('#tab-display');
  await settings.click('#test');
  await overlay.waitForFunction(() => document.querySelector('#media video')?.currentTime > 0.5, null, { timeout: 15_000 });
  await app.close();
  console.log("L'appli installée fonctionne.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
