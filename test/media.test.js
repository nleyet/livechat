'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractMedia } = require('../src/main/media');

const message = ({ attachments = [], embeds = [], content = '' } = {}) => ({
  id: '1',
  content,
  cleanContent: content,
  author: { displayName: 'Bob' },
  member: { displayName: 'Bobby' },
  attachments: new Map(attachments.map((a, i) => [String(i), { id: String(i), ...a }])),
  embeds: embeds.map((e) => ({ data: { type: e.type }, ...e })),
});
const attachment = (name, contentType) => ({ name, contentType, url: `https://cdn.discordapp.com/${name}` });

test('garde les vidéos et images jointes, dans l’ordre', () => {
  const items = extractMedia(
    message({
      content: 'regarde <:kek:123> https://exemple.fr/x',
      attachments: [
        attachment('a.mp4', 'video/mp4'),
        attachment('b.gif', 'image/gif'),
        attachment('c.pdf', 'application/pdf'),
        attachment('d.MOV', null),
      ],
    }),
  );
  assert.deepEqual(items.map((i) => i.kind), ['video', 'image', 'video']);
  assert.equal(items[0].author, 'Bobby');
  assert.equal(items[0].text, 'regarde :kek:');
});

test('un gif Tenor devient une vidéo en boucle', () => {
  const [item] = extractMedia(
    message({
      embeds: [{
        type: 'gifv',
        url: 'https://tenor.com/view/x',
        video: { url: 'https://media.tenor.com/x.mp4', proxyURL: 'https://images-ext-1.discordapp.net/x.mp4' },
      }],
    }),
  );
  assert.equal(item.kind, 'loop');
  assert.deepEqual(item.sources, ['https://images-ext-1.discordapp.net/x.mp4', 'https://media.tenor.com/x.mp4']);
});

test('ne contacte jamais directement un site inconnu', () => {
  const embeds = [
    { type: 'video', url: 'https://pirate.example/v', video: { url: 'https://pirate.example/v.mp4' } },
    { type: 'video', url: 'https://eviltenor.com/v', video: { url: 'https://eviltenor.com/v.mp4' } },
    { type: 'image', url: 'https://pirate.example/i.png', thumbnail: { url: 'https://pirate.example/i.png' } },
  ];
  assert.deepEqual(extractMedia(message({ embeds })), []);
});

test('un lien pris en charge ne passe qu’une fois, malgré son aperçu', () => {
  const url = 'https://x.com/bob/status/123';
  const items = extractMedia(message({
    content: `mdr ${url}`,
    embeds: [{ type: 'rich', url, video: { proxyURL: 'https://images-ext-1.discordapp.net/v.mp4' } }],
  }));
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].link, { site: 'twitter', id: '123' });
  assert.equal(items[0].text, 'mdr');
});

test('un message sans média donne un texte, avec ses retours à la ligne', () => {
  const [item, ...rest] = extractMedia(message({ content: 'salut   tout\nle monde https://exemple.fr' }));
  assert.equal(rest.length, 0);
  assert.equal(item.kind, 'text');
  assert.equal(item.text, 'salut tout\nle monde');
  assert.equal(item.mayEmbed, true);
  assert.deepEqual(extractMedia(message({ content: 'https://exemple.fr' })), []);
});

test('ignore les vignettes d’articles et les lecteurs inconnus', () => {
  const embeds = [
    { type: 'video', url: 'https://vimeo.com/1', video: { url: 'https://player.vimeo.com/1' }, thumbnail: { proxyURL: 'https://images-ext-1.discordapp.net/t.jpg' } },
    { type: 'article', url: 'https://lemonde.fr', thumbnail: { proxyURL: 'https://images-ext-1.discordapp.net/a.jpg' } },
  ];
  assert.deepEqual(extractMedia(message({ embeds })), []);
});

test('un son garde son vrai nom de fichier', () => {
  const items = extractMedia(message({ attachments: [
    attachment('chanson.mp3', 'audio/mpeg'),
    { ...attachment('t_dr_le.mp3', 'audio/mpeg'), title: 'Été drôle' },
    attachment('note.OGG', null),
  ] }));
  assert.deepEqual(items.map((i) => [i.kind, i.name]), [['video', 'chanson.mp3'], ['video', 'Été drôle.mp3'], ['video', 'note.OGG']]);
});
