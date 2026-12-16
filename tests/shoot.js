/* Screenshot pages with headless Chrome over the DevTools protocol (no npm packages; Node 22+).
   node tests/shoot.js <out-dir> <width>x<height> <url> [<url> ...]
   Each URL is loaded in a fresh tab, given 1.5 s to settle, then saved as <out-dir>/<hash or "page">.png. */
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const [outDir, size, ...urls] = process.argv.slice(2);
const [w, h] = size.split('x').map(Number);
const port = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'shoot-'));
const chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let ver;
  for (let i = 0; i < 50 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(100); } }
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const waiting = new Map();
  ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } });
  const send = (method, params = {}, sessionId) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
  for (const url of urls) {
    const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
    const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true }, sessionId);
    await send('Page.navigate', { url }, sessionId);
    await sleep(1500);
    const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const name = (new URL(url).hash.slice(1) || 'page') + '.png';
    fs.writeFileSync(path.join(outDir, name), Buffer.from(shot.result.data, 'base64'));
    console.log(path.join(outDir, name));
    await send('Target.closeTarget', { targetId });
  }
  ws.close();
  chrome.on('exit', () => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* chrome may leave a lock file behind */ } });
  chrome.kill();
})().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
