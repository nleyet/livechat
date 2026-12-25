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

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  await Promise.all([
    tiktok('actuel', {}),
    tiktok('referer', { referer: 'https://fr.lenyet.livechat/' }),
    tiktok('ua', { cleanUA: true }),
    tiktok('ua-referer', { cleanUA: true, referer: 'https://nleyet.github.io/' }),
    tiktok('parent-https', { parent: 'https://nleyet.github.io/' }),
    tiktok('autre-video', { id: '7106594312292453675' }),
  ]);
  for (const h of ['electron', 'node']) await Promise.all([
    get(`https://www.tiktok.com/@scout2015/video/${T}`, h),
    get(`https://d.tnktok.com/@scout2015/video/${T}`, h),
    get(`https://offload.tnktok.com/generate/video/${T}`, h),
    ...['www.instagram.com', 'www.vxinstagram.com', 'd.vxinstagram.com', 'kkinstagram.com', 'www.ddinstagram.com', 'www.oginstagram.com'].map((d) => get(`https://${d}/reel/Chunk8-jurw/`, h)),
    get('https://www.instagram.com/reel/Chunk8-jurw/embed/captioned/', h),
  ]);
  await Promise.all(IG.map(insta));
  app.exit(0);
});
