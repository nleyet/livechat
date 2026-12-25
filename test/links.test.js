'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { HOSTS, parseLink, findLinks, resolveLink } = require('../src/main/links');

test('reconnaît les différentes formes de liens', () => {
  for (const url of [
    'https://x.com/bob/status/123456?s=20',
    'https://twitter.com/bob/status/123456/video/1',
    'https://mobile.twitter.com/i/web/status/123456',
    'https://fxtwitter.com/bob/status/123456',
    'https://vxtwitter.com/bob/status/123456',
  ]) assert.deepEqual(parseLink(url), { site: 'twitter', id: '123456' }, url);

  const youtube = { site: 'youtube', id: 'jNQXAC9IVRw', vertical: false, start: 0 };
  assert.deepEqual(parseLink('https://www.youtube.com/watch?v=jNQXAC9IVRw&list=x'), youtube);
  assert.deepEqual(parseLink('https://youtu.be/jNQXAC9IVRw?t=1m30s'), { ...youtube, start: 90 });
  assert.deepEqual(parseLink('https://youtube.com/shorts/jNQXAC9IVRw'), { ...youtube, vertical: true });

  assert.deepEqual(parseLink('https://www.tiktok.com/@bob/video/6718335390845095173'), { site: 'tiktok', id: '6718335390845095173', photo: false });
  assert.deepEqual(parseLink('https://vm.tiktok.com/ZMabc123/'), { site: 'tiktok', id: 'ZMabc123', short: true });
});

test('ignore les pages sans vidéo et les sites qui imitent les vrais', () => {
  for (const url of [
    'https://x.com/bob',
    'https://www.youtube.com/@bob',
    'https://notx.com/bob/status/1',
    'https://x.com.pirate.example/bob/status/1',
    'https://www.tiktok.com/@bob',
    'pas un lien',
  ]) assert.equal(parseLink(url), null, url);
});

test('trouve les liens dans un message, sans doublon ni lien entre chevrons', () => {
  const links = findLinks('mdr https://x.com/a/status/1 ||https://youtu.be/jNQXAC9IVRw|| https://twitter.com/a/status/1 <https://x.com/a/status/2>');
  assert.deepEqual(links.map((l) => l.id), ['1', 'jNQXAC9IVRw']);
});

const json = (body) => ({ ok: true, json: async () => body });

test('tweet : garde la meilleure vidéo raisonnable, les gifs et les photos', async () => {
  const fetch = async () => json({
    __typename: 'Tweet',
    text: 'Regardez &amp; ça\n\nhttps://t.co/abc',
    user: { name: 'Bob', screen_name: 'bob', profile_image_url_https: 'https://pbs.twimg.com/a.jpg' },
    mediaDetails: [
      { type: 'video', video_info: { variants: [
        { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' },
        { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/petit.mp4' },
        { content_type: 'video/mp4', bitrate: 25128000, url: 'https://video.twimg.com/4k.mp4' },
        { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/moyen.mp4' },
      ] } },
      { type: 'animated_gif', video_info: { variants: [{ content_type: 'video/mp4', bitrate: 0, url: 'https://video.twimg.com/gif.mp4' }] } },
      { type: 'photo', media_url_https: 'https://pbs.twimg.com/p.jpg' },
    ],
  });
  const tweet = { name: 'Bob', handle: 'bob', avatar: 'https://pbs.twimg.com/a.jpg', text: 'Regardez & ça' };
  assert.deepEqual(await resolveLink({ site: 'twitter', id: '1' }, { fetch }), [
    { kind: 'video', sources: ['https://video.twimg.com/moyen.mp4'], tweet },
    { kind: 'loop', sources: ['https://video.twimg.com/gif.mp4'], tweet },
    { kind: 'image', sources: ['https://pbs.twimg.com/p.jpg'], tweet },
  ]);
});

test('tweet sensible : passe par FxTwitter ; panne totale : rien, sans erreur', async (t) => {
  t.mock.method(console, 'error', () => {});
  const fetch = async (url) =>
    url.startsWith(HOSTS.tweet)
      ? json({ __typename: 'TweetTombstone' })
      : json({ tweet: { text: 'x', media: { videos: [{ type: 'video', url: 'https://video.twimg.com/v.mp4' }] } } });
  assert.equal((await resolveLink({ site: 'twitter', id: '1' }, { fetch }))[0].sources[0], 'https://video.twimg.com/v.mp4');
  const down = async () => { throw new Error('hors ligne'); };
  assert.deepEqual(await resolveLink({ site: 'twitter', id: '1' }, { fetch: down }), []);
  assert.deepEqual(await resolveLink({ site: 'tiktok', id: 'x', short: true }, { fetch: down }), []);
});

test('tweet sans média, et très long tweet complété par FxTwitter', async () => {
  const fetch = async (url) =>
    url.startsWith(HOSTS.tweet)
      ? json({ __typename: 'Tweet', text: 'Le début', note_tweet: { id: 'x' }, user: { name: 'Bob', screen_name: 'bob' } })
      : json({ tweet: { text: 'Le début et la fin', author: { name: 'Bob', screen_name: 'bob' } } });
  const [item] = await resolveLink({ site: 'twitter', id: '1' }, { fetch });
  assert.equal(item.kind, 'text');
  assert.equal(item.tweet.text, 'Le début et la fin');
});

test('lien court TikTok : suivi, mais jamais hors de TikTok', async () => {
  const visited = [];
  const redirect = (location) => async (url) => {
    visited.push(url);
    return { headers: new Headers({ location }) };
  };
  const link = { site: 'tiktok', id: 'ZMabc', short: true };
  const [item] = await resolveLink(link, { fetch: redirect('https://www.tiktok.com/@bob/video/6718335390845095173?x=1') });
  assert.deepEqual([item.kind, item.sources], ['video', ['https://offload.tnktok.com/generate/video/6718335390845095173']]);
  assert.match(item.backup.sources[0], /player\/v1\/6718335390845095173/);
  visited.length = 0;
  assert.deepEqual(await resolveLink(link, { fetch: redirect('https://pirate.example/') }), []);
  assert.deepEqual(visited, ['https://vm.tiktok.com/ZMabc']);
});

test('Instagram : reconnaît les posts et les Reels, pas les profils', () => {
  for (const url of [
    'https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc',
    'https://www.instagram.com/reels/Chunk8-jurw/',
    'https://instagram.com/bob.b/p/Chunk8-jurw/',
    'https://www.ddinstagram.com/p/Chunk8-jurw',
  ]) assert.deepEqual(parseLink(url), { site: 'instagram', id: 'Chunk8-jurw' }, url);
  assert.equal(parseLink('https://www.instagram.com/bob/'), null);
  assert.equal(parseLink('https://pasinstagram.com/p/Chunk8-jurw'), null);
});

test('Instagram : lit la vidéo, l’auteur et la légende', async () => {
  const page = (tags) => async () => ({ ok: true, text: async () => Object.entries(tags).map(([k, v]) => `<meta property="og:${k}" content="${v}">`).join('') });
  const tags = {
    title: 'Bob &amp; Co (@bob.b)',
    description: '🖼️ 1 / 3  ❤️ 1,2  💬 3\n\nC&#39;est &quot;drôle&quot;',
    video: 'https://www.oginstagram.com/offload/x/1?v=2&amp;sig=a',
    image: 'https://www.oginstagram.com/offload/x/1?thumbnail=1',
  };
  const link = { site: 'instagram', id: 'x' };
  const tweet = { name: 'Bob & Co', handle: 'bob.b', avatar: null, text: 'C\'est "drôle"' };
  assert.deepEqual(await resolveLink(link, { fetch: page(tags) }), [
    { kind: 'video', sources: ['https://www.oginstagram.com/offload/x/1?v=2&sig=a'], tweet },
  ]);
  const { video, ...photo } = tags;
  assert.equal((await resolveLink(link, { fetch: page(photo) }))[0].kind, 'image');
  assert.deepEqual(await resolveLink(link, { fetch: page({ title: 'x', image: 'https://pirate.example/i.png' }) }), []);
  assert.deepEqual(await resolveLink(link, { fetch: async () => ({ ok: false, status: 403 }) }), []);
});
