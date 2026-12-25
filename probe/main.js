const { app, BrowserWindow, session, net } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = '6718335390845095173';
const IG = ['reel/Chunk8-jurw', 'p/aye83DjauH', 'p/BQ0eAlwhDrw'];
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
setTimeout(() => app.exit(0), 170000);

async function tiktok(name, { referer, cleanUA, id = T, parent }) {
  const ses = session.fromPartition(name);
  if (cleanUA) ses.setUserAgent(ses.getUserAgent().replace(/ (Electron|probe|livechat)\/\S+/gi, ''));
  const log = [];
  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    if (referer && d.url.includes('/player/v1/')) d.requestHeaders.Referer = referer;
    cb({ requestHeaders: d.requestHeaders });
  });
  ses.webRequest.onCompleted((d) => { if (d.statusCode >= 400 || /player|item|video\/tos|\/api\//.test(d.url)) log.push(`${d.statusCode} ${d.resourceType} ${d.url.slice(0, 170)}`); });
  if (parent) ses.protocol.handle('https', (r) => r.url.startsWith(parent) ? new Response(html, { headers: { 'content-type': 'text/html' } }) : ses.fetch(r, { bypassCustomProtocolHandlers: true }));
  const html = `<body><script>window.m=[];addEventListener('message',e=>{m.push(JSON.stringify(e.data).slice(0,150));if(e.data&&e.data.type==='onPlayerReady')f.contentWindow.postMessage({type:'play','x-tiktok-player':true},'*')});</script><iframe id=f allow="autoplay" width=400 height=700 src="https://www.tiktok.com/player/v1/${id}?controls=0&rel=0"></iframe>`;
  const w = new BrowserWindow({ width: 500, height: 800, webPreferences: { session: ses } });
  if (parent) await w.loadURL(parent).catch((e) => console.log(e.message));
  else { const f = path.join(os.tmpdir(), name + '.html'); fs.writeFileSync(f, html); await w.loadFile(f).catch(() => {}); }
  await sleep(9000);
  const frame = w.webContents.mainFrame.frames[0];
  const v = frame && await Promise.race([frame.executeJavaScript(`(()=>{const v=document.querySelector('video');return JSON.stringify([v&&v.currentTime,v&&v.videoWidth,v&&v.error&&v.error.code,document.body.innerText.slice(0,100)])})()`).catch(String), sleep(2000)]);
  const m = await w.webContents.executeJavaScript('window.m');
  console.log(`\n### TIKTOK ${name}\n UA ${ses.getUserAgent()}\n video ${v}\n ${m.filter((x) => !/onCurrentTime/.test(x)).slice(0, 10).join('\n ')}\n --\n ${log.slice(0, 14).join('\n ')}`);
  w.destroy();
}

async function get(url, how = 'electron') {
  try {
    const r = await (how === 'node' ? fetch : net.fetch)(url, { signal: AbortSignal.timeout(20000) });
    const type = r.headers.get('content-type'); const b = Buffer.from(await r.arrayBuffer());
    const t = b.toString('utf8');
    const info = /html|json/.test(type || '') ? ` og:video=${/og:video[^>]*content="([^"]*)/.exec(t)?.[1]?.slice(0, 200)} video_url=${/video_url\\*":\\*"([^"]{0,150})/.exec(t)?.[1]} playAddr=${/"playAddr":"([^"]{0,120})/.exec(t)?.[1]} title=${/<title>([^<]{0,80})/.exec(t)?.[1]}` : '';
    console.log(`\n${how} ${url}\n  -> ${r.status} ${type} ${b.length} ${r.url.slice(0, 160)}${info}`);
  } catch (e) { console.log(`\n${how} ${url}\n  -> ${e.message} ${e.cause?.code || ''}`); }
}

async function insta(id) {
  const ses = session.fromPartition('ig' + id); const log = [];
  ses.webRequest.onCompleted((d) => { if (d.statusCode >= 400 || d.resourceType === 'media' || /graphql/.test(d.url)) log.push(`${d.statusCode} ${d.resourceType} ${d.url.slice(0, 130)}`); });
  const w = new BrowserWindow({ width: 500, height: 900, webPreferences: { session: ses } });
  await w.loadURL(`https://www.instagram.com/${id}/embed/captioned/`).catch((e) => console.log(e.message));
  await sleep(4000);
  const look = `(()=>{const v=document.querySelector('video');return JSON.stringify({url:location.href,video:v&&[(v.currentSrc||v.src).slice(0,120),v.currentTime,v.videoWidth],imgs:[...document.images].filter(i=>i.naturalWidth>200).map(i=>i.naturalWidth+'x'+i.naturalHeight+' '+i.className),btn:[...document.querySelectorAll('[role=button],button,a.EmbedVideo,.EmbeddedMedia *')].slice(0,12).map(e=>e.tagName+'.'+e.className+'|'+(e.getAttribute('aria-label')||'')),text:document.body.innerText.slice(0,200),hasUrl:/video_url/.test(document.documentElement.innerHTML)})})()`;
  console.log(`\n### INSTA ${id}\n ${await w.webContents.executeJavaScript(look)}`);
  w.webContents.sendInputEvent({ type: 'mouseDown', x: 240, y: 350, button: 'left', clickCount: 1 }); w.webContents.sendInputEvent({ type: 'mouseUp', x: 240, y: 350, button: 'left', clickCount: 1 });
  await sleep(4000);
  console.log(` après clic ${await w.webContents.executeJavaScript(look)}\n ${log.slice(0, 10).join('\n ')}`);
  w.destroy();
}


const REF = 'https://fr.lenyet.livechat/';
async function tk(name, { query = 'controls=0&rel=0', id = T, send = true }) {
  const ses = session.fromPartition(name); const log = [];
  ses.webRequest.onBeforeSendHeaders((d, cb) => { if (d.url.includes('/player/v1/')) d.requestHeaders.Referer = REF; cb({ requestHeaders: d.requestHeaders }); });
  ses.webRequest.onErrorOccurred((d) => log.push(`${d.error} ${d.resourceType} ${d.url.slice(0, 120)}`));
  ses.webRequest.onCompleted((d) => { if (d.statusCode >= 400 || d.resourceType === 'media' || /video\/tos/.test(d.url)) log.push(`${d.statusCode} ${d.resourceType} ${d.url.slice(0, 120)}`); });
  const t0 = Date.now();
  const html = `<body><script>const t0=Date.now();window.m=[];addEventListener('message',e=>{if(typeof e.data==='object'&&e.data.type!=='onCurrentTime'||m.length<6)m.push((Date.now()-t0)+' '+JSON.stringify(e.data).slice(0,150));});${send ? `setInterval(()=>f.contentWindow.postMessage({type:'play','x-tiktok-player':true},'*'),1000)` : ''}</script><iframe id=f allow="autoplay" width=400 height=700 src="https://www.tiktok.com/player/v1/${id}?${query}"></iframe>`;
  const w = new BrowserWindow({ width: 500, height: 800, x: 0, y: 0, webPreferences: { session: ses } });
  const f = path.join(os.tmpdir(), name + '.html'); fs.writeFileSync(f, html); await w.loadFile(f).catch(() => {});
  for (const wait of [5000, 9000]) {
    await sleep(wait);
    const frame = w.webContents.mainFrame.frames[0];
    const v = frame && await Promise.race([frame.executeJavaScript(`(()=>{const all=[];const walk=r=>{for(const e of r.querySelectorAll('*')){if(/^(VIDEO|AUDIO|CANVAS)$/.test(e.tagName))all.push([e.tagName,e.currentTime,e.videoWidth,e.paused,e.muted,e.volume,e.error&&e.error.message,(e.currentSrc||'').slice(0,80)]);if(e.shadowRoot)walk(e.shadowRoot)}};walk(document);return JSON.stringify([all,document.visibilityState,document.hasFocus(),document.body.innerText.slice(0,120)])})()`).catch(String), sleep(2000)]);
    console.log(`TK ${name} +${Date.now() - t0} ${v}`);
  }
  console.log(' ' + (await w.webContents.executeJavaScript('window.m')).slice(0, 14).join('\n ') + '\n --\n ' + log.slice(0, 12).join('\n '));
  w.destroy();
}
async function ig(id) {
  const w = new BrowserWindow({ show: false, width: 500, height: 900, webPreferences: { partition: 'ig' + id } });
  w.webContents.setAudioMuted(true);
  w.loadURL(`https://www.instagram.com/${id}/embed/captioned/`).catch((e) => console.log(e.message));
  let r; for (let i = 0; i < 24; i++) { await sleep(500);
    r = await Promise.race([w.webContents.executeJavaScript(`JSON.stringify({v:[...document.querySelectorAll('video')].map(v=>v.currentSrc||v.src),i:[...document.querySelectorAll('img.EmbeddedMediaImage')].map(i=>i.naturalWidth+' '+i.src.slice(0,60)),play:!!document.querySelector('.PlayButtonSprite'),watch:!!document.querySelector('.WatchOnInstagram'),user:document.querySelector('.UsernameText')?.textContent,av:document.querySelector('.Avatar img, a.Avatar img')?.src?.slice(0,60),cap:document.querySelector('.Caption')?.innerText?.slice(0,150),title:document.title,cls:document.querySelector('.EmbedFrame,.Embed')?.className,text:document.body.innerText.slice(0,100)})`), sleep(3000).then(() => '{}')]).catch(() => '{}');
    const o = JSON.parse(r); if (o.v?.length || o.i?.length && i > 8) break; }
  w.destroy(); const o = JSON.parse(r);
  console.log(`\nIG ${id} ${r.slice(0, 900)}`);
  const h = await (await net.fetch(`https://www.oginstagram.com/${id}/`).catch(() => null))?.text() ?? '';
  const og = (k) => new RegExp(`${k}"[^>]*content="([^"]*)`).exec(h)?.[1]?.replace(/&amp;/g, '&');
  console.log(` OG title=${og('og:title')} desc=${og('og:description')?.slice(0, 80)} video=${og('og:video')?.slice(0, 90)} image=${og('og:image')?.slice(0, 90)}`);
  for (const src of [o.v?.[0], og('og:video')].filter(Boolean)) {
    const p = new BrowserWindow({ show: true, width: 300, height: 300 }); const f = path.join(os.tmpdir(), 'v' + Math.random() + '.html'); fs.writeFileSync(f, '<video id=v autoplay></video>'); await p.loadFile(f);
    await p.webContents.executeJavaScript(`v.src=${JSON.stringify(src)};0`); await sleep(5000);
    console.log(`  lecture ${src.slice(0, 60)} ${await p.webContents.executeJavaScript('JSON.stringify([v.currentTime,v.videoWidth,v.videoHeight,v.error&&v.error.message])')}`); p.destroy();
  }
}
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  await tk('play', {});
  await tk('autoplay', { query: 'autoplay=1&controls=0&rel=0', send: false });
  await tk('controles', { query: 'autoplay=1', send: false, id: '7106594312292453675' });
  await Promise.all(['reel/Chunk8-jurw', 'p/aye83DjauH', 'p/BQ0eAlwhDrw', 'p/fA9uwTtkSN', 'p/tsxp1hhQTG', 'reel/CDUMkliABpa'].map((x) => ig(x).catch((e) => console.log(x, e.message))));
  app.exit(0);
});
