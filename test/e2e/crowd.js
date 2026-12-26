'use strict';

// Vérifie le nombre de personnes connectées, avec plusieurs applis à la fois face
// au même faux Discord.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFakeDiscord } = require('./fake-discord');
const { launch, sleep, until } = require('./driver');

(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'livechat-crowd-'));
  const discord = await startFakeDiscord({});
  const { emojis } = discord;
  const code = `livechat-${Buffer.from(JSON.stringify(['a.b.c', discord.GUILD, discord.CHANNEL])).toString('base64url')}`;
  const running = new Set();
  // Un signe de vie par seconde au lieu de 90.
  const open = async (name) => {
    const app = await launch({ LIVECHAT_TEST_API: discord.api, LIVECHAT_USER_DATA: path.join(work, name), LIVECHAT_TEST_BEAT: '1000' });
    running.add(app);
    const page = app.page('settings');
    await until(`${name} : réglages ouverts`, () => page.textContent('#status'), 20_000);
    if (!(await page.call('state')).hasToken) await page.call('connect', code);
    const stop = (how) => async () => {
      await app[how]();
      running.delete(app);
    };
    return { page, quit: stop('quit'), crash: stop('crash'), listening: async () => /Écoute/.test(await page.textContent('#status')) };
  };
  const shows = (app, text) => async () => (await app.page.textContent('#people')).includes(text);
  const statuses = (...expected) => () => JSON.stringify(discord.statuses()) === JSON.stringify(expected);
  const beacons = () => emojis.items.filter((e) => e.name.startsWith('livechat_') && e.id !== 'vieux');

  try {
    const now = Math.floor(Date.now() / 1000);
    emojis.items.push({ id: 'logo', name: 'LUL' }, { id: 'vieux', name: `livechat_deadbeef_${now - 9999}` });
    const alice = await open('alice');
    await until('seule : le singulier', shows(alice, 'la seule personne'));
    await until('seule : statut du bot', statuses('1 personne sur LiveChat'));
    await until('balise abandonnée effacée, emoji du bot gardé', () => emojis.items.map((e) => e.id).includes('logo') && !emojis.items.some((e) => e.id === 'vieux'));

    let bob = await open('bob');
    await until('deux : vu par bob', shows(bob, '2 personnes'));
    await until('deux : vu par alice', shows(alice, '2 personnes'));
    await until('deux : même statut partout', statuses('2 personnes sur LiveChat', '2 personnes sur LiveChat'));

    await bob.quit();
    assert.equal(beacons().length, 1, 'quitter efface la balise');
    await until('bob a quitté', shows(alice, 'la seule personne'));
    await until('bob a quitté : statut', statuses('1 personne sur LiveChat'));

    bob = await open('bob');
    await until('bob revient', shows(alice, '2 personnes'));
    await bob.crash();
    assert.equal(beacons().length, 2, 'un plantage laisse la balise');
    bob = await open('bob');
    await until('relancée après un plantage : pas comptée double', shows(bob, '2 personnes'));
    assert.equal(beacons().length, 2);
    await bob.crash();
    await until('plantage : oubliée après quelques tours', shows(alice, 'la seule personne'), 15_000);

    emojis.refuse = true;
    await sleep(1500);
    emojis.requests.length = 0;
    await sleep(6500);
    const refused = emojis.requests.length;
    assert.ok(refused >= 1 && refused <= 3, `respecte retry_after (${refused} appels en 6,5 s)`);
    assert.ok(await alice.listening(), 'une limite de débit ne gêne pas la connexion');
    assert.ok(await shows(alice, 'la seule personne')(), 'le dernier nombre connu reste');
    console.log(`  ok  limite de débit respectée (${refused} appels en 6,5 s)`);
    bob = await open('bob');
    await until('sans compteur : bob écoute quand même', bob.listening);
    assert.equal(await bob.page.isVisible('#people'), false, 'pas de nombre inventé');
    emojis.refuse = false;
    await until('le compteur repart tout seul', async () => (await shows(alice, '2 personnes')()) && shows(bob, '2 personnes')(), 15_000);

    await alice.page.call('disconnect');
    await until('déconnectée : balise effacée', () => beacons().length === 1);
    await until('déconnectée : plus comptée', shows(bob, 'la seule personne'));
  } finally {
    for (const app of running) await app.quit().catch(() => {});
    discord.close();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().then(
  () => { console.log('Tout est bon.'); process.exit(0); },
  (error) => { console.error(error); process.exit(1); },
);
