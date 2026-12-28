'use strict';

const http = require('node:http');
const zlib = require('node:zlib');
const { WebSocketServer } = require('ws');

const BOT = { id: '100000000000000001', username: 'LiveChat', discriminator: '0', avatar: null, bot: true };
const USER = { id: '100000000000000002', username: 'bob', global_name: 'Bob', discriminator: '0', avatar: null };
const GUILD = '200000000000000001';
const CHANNEL = '300000000000000001';
const OTHER = '300000000000000002';
const DM = '300000000000000003';
/** Pas sur le serveur, contrairement à USER. */
const STRANGER = { id: '100000000000000003', username: 'inconnu', discriminator: '0', avatar: null };

/** Juste assez de l'API Discord pour connecter discord.js et poster des messages. */
async function startFakeDiscord(files) {
  // Une fonction d'envoi par appli connectée.
  const senders = new Set();
  let closeWith = null;
  let sequence = 0;
  let messages = 0;
  // Le dernier statut de chaque session. Comme le vrai Discord, garde celles qui
  // ont coupé sans dire au revoir (code 1000).
  const presences = [];
  const memberRequests = [];
  // Emojis d'application, où les applis se comptent. `refuse` imite une limite de
  // débit, et `refuseWrites` la même pour les seules écritures.
  const emojis = { items: [], requests: [], refuse: false, refuseWrites: false };

  function answerEmojis(req, res, body) {
    const id = req.url.split('/emojis/')[1];
    emojis.requests.push({ method: req.method, at: Date.now() });
    if (emojis.refuse || (emojis.refuseWrites && req.method === 'PATCH')) {
      res.writeHead(429, { 'retry-after': '3' });
      return res.end('{"message":"You are being rate limited.","retry_after":3,"global":false}');
    }
    if (req.method === 'GET') return res.end(JSON.stringify({ items: emojis.items }));
    if (req.method === 'POST') {
      const { name, image } = JSON.parse(body);
      if (!/^\w{2,32}$/.test(name) || !image.startsWith('data:image/png;base64,')) return res.writeHead(400).end('{}');
      const emoji = { id: String(400000000000000000n + BigInt(emojis.requests.length)), name };
      emojis.items.push(emoji);
      return res.writeHead(201).end(JSON.stringify(emoji));
    }
    const emoji = emojis.items.find((e) => e.id === id);
    if (!emoji) return res.writeHead(404).end('{}');
    if (req.method === 'DELETE') {
      emojis.items.splice(emojis.items.indexOf(emoji), 1);
      return res.writeHead(204).end();
    }
    emoji.name = JSON.parse(body).name;
    return res.end(JSON.stringify(emoji));
  }

  const server = http.createServer((req, res) => {
    const file = files[req.url.split('?')[0]];
    if (file) {
      const { type, body } = file;
      res.writeHead(200, { 'content-type': type, 'content-length': body.length });
      return res.end(body);
    }
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/gateway/bot')) {
      if (req.headers.authorization === 'Bot mauvaise.cle.ici') {
        res.statusCode = 401;
        return res.end('{"message":"401: Unauthorized","code":0}');
      }
      return res.end(JSON.stringify({
        url: `ws://127.0.0.1:${server.address().port}`,
        shards: 1,
        session_start_limit: { total: 1000, remaining: 999, reset_after: 0, max_concurrency: 1 },
      }));
    }
    if (req.url.startsWith(`/api/v10/applications/${BOT.id}/emojis`)) {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      return req.on('end', () => answerEmojis(req, res, body));
    }
    if (req.url === `/api/v10/guilds/${GUILD}/members/${USER.id}`) {
      memberRequests.push(req.url);
      return res.end(JSON.stringify({ user: USER, nick: 'Bobby', roles: [], avatar: null }));
    }
    res.statusCode = 404;
    res.end('{"message":"404","code":0}');
  });

  new WebSocketServer({ server }).on('connection', (socket, req) => {
    const deflate = req.url.includes('zlib-stream') ? zlib.createDeflate() : null;
    let chunks = [];
    deflate?.on('data', (c) => chunks.push(c));
    const send = (payload) => {
      const text = JSON.stringify(payload);
      if (!deflate) return socket.send(text);
      deflate.write(text);
      deflate.flush(zlib.constants.Z_SYNC_FLUSH, () => {
        const data = Buffer.concat(chunks);
        chunks = [];
        if (data.length) socket.send(data);
      });
    };
    const dispatch = (t, d) => send({ op: 0, t, s: ++sequence, d });
    const presence = { text: null };
    presences.push(presence);
    socket.on('close', (code) => {
      senders.delete(dispatch);
      if (code === 1000) presences.splice(presences.indexOf(presence), 1);
    });
    send({ op: 10, d: { heartbeat_interval: 40_000 } });
    socket.on('message', (raw) => {
      const { op, d } = JSON.parse(raw);
      if (op === 1) send({ op: 11 });
      if (op === 3) presence.text = d.activities[0].state;
      if (op === 6 || op === 2) {
        senders.add(dispatch);
        closeWith = (code) => socket.close(code);
      }
      if (op === 6) dispatch('RESUMED', {});
      if (op !== 2) return;
      if (d.token === 'sans.intent.actif') return socket.close(4014);
      dispatch('READY', {
        v: 10, user: BOT, guilds: [{ id: GUILD, unavailable: true }], session_id: 'x',
        resume_gateway_url: `ws://127.0.0.1:${server.address().port}`, application: { id: BOT.id, flags: 0 }, shard: [0, 1],
      });
      const channel = (id, name, position) => ({ id, type: 0, name, position, permission_overwrites: [], parent_id: null });
      // Comme le vrai Discord : la description des serveurs arrive un peu après.
      setTimeout(() => dispatch('GUILD_CREATE', {
        id: GUILD, name: 'La bande', owner_id: USER.id, member_count: 2, large: false, unavailable: false,
        roles: [{ id: GUILD, name: '@everyone', permissions: '66560', position: 0, color: 0, hoist: false, managed: false, mentionable: false }],
        emojis: [], features: [], stickers: [], voice_states: [], presences: [], threads: [], stage_instances: [], guild_scheduled_events: [],
        channels: [channel(OTHER, 'général', 0), channel(CHANNEL, 'livechat', 1)],
        members: [{ user: BOT, roles: [], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false }],
      }), 300);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  function post({ channel = CHANNEL, content = '', attachments = [], embeds = [], id, event = 'MESSAGE_CREATE', ...extra }) {
    const messageId = id ?? String(((BigInt(Date.now()) - 1420070400000n) << 22n) + BigInt(++messages));
    const message = {
      id: messageId, channel_id: channel, guild_id: GUILD, author: USER, content,
      member: { nick: 'Bobby', roles: [], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false },
      timestamp: new Date().toISOString(), edited_timestamp: null, tts: false, mention_everyone: false,
      mentions: [], mention_roles: [], pinned: false, type: 0, embeds,
      attachments: attachments.map((a, i) => ({ id: String(i + 1), size: 1, proxy_url: a.url, ...a })),
      ...extra,
    };
    for (const send of senders) send(event, message);
    return messageId;
  }
  /** Message privé au bot : ni serveur, ni membre. */
  const postPrivate = (message) => post({ channel: DM, guild_id: undefined, member: undefined, ...message });
  return { postPrivate, memberRequests, BOT, STRANGER, api: `${origin}/api`, origin, post, emojis, statuses: () => presences.map((p) => p.text), close: () => server.close(), drop: (code) => closeWith(code), GUILD, CHANNEL, OTHER };
}

module.exports = { startFakeDiscord };
