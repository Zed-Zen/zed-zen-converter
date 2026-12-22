/**
 * Smoke test for the PACKAGED app (run `npm run package` first).
 *
 * Starts out/ZED-ZEN Media Converter-<platform>-<arch>, connects to its window
 * over the DevTools protocol and runs one conversion of each kind through the
 * same bridge the UI uses. "The process is still running" proves nothing: when
 * the main process fails to load, Electron shows an error dialog and stays up.
 *
 * Run: node scripts/smoke-test.js   (Linux without a display: xvfb-run -a node ...)
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const ffmpegPath = require('ffmpeg-static');

const PORT = 9377;
const appDir = path.join(__dirname, '..', 'out', `ZED-ZEN Media Converter-${process.platform}-${process.arch}`);
const executable = {
  win32: 'ZedZen-Converter.exe',
  darwin: 'ZED-ZEN Media Converter.app/Contents/MacOS/ZedZen-Converter',
}[process.platform] || 'ZedZen-Converter';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findPage(app) {
  for (let i = 0; i < 60; i++) {
    if (app.exitCode !== null) throw new Error(`The app exited with code ${app.exitCode}`);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = targets.find((t) => t.type === 'page' && t.url.includes('main_window'));
      if (page) return page;
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  throw new Error('The app window did not open within 30 seconds');
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('Cannot connect to the app window'));
  });
  const pending = new Map();
  const requests = [];
  let nextId = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) pending.get(message.id)(message);
    else if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url);
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    pending.set(++nextId, resolve);
    socket.send(JSON.stringify({ id: nextId, method, params }));
  });
  const evaluate = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  return { send, evaluate, requests, close: () => socket.close() };
}

function check(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`ok - ${message}`);
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zedzen-smoke-'));
  const outputFolder = path.join(work, 'out');
  await sharp({ create: { width: 30, height: 20, channels: 3, background: '#8b5cff' } }).png().toFile(path.join(work, 'image.png'));
  spawnSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10:duration=1', path.join(work, 'video.mkv')]);
  fs.writeFileSync(path.join(work, 'text.txt'), 'Hello\n\nWorld');

  const app = spawn(path.join(appDir, executable), [
    '--no-sandbox', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(work, 'profile')}`,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  app.on('error', (error) => { log += error.message; });
  app.stdout.on('data', (chunk) => { log += chunk; });
  app.stderr.on('data', (chunk) => { log += chunk; });

  try {
    const page = await connect((await findPage(app)).webSocketDebuggerUrl);
    await page.send('Network.enable');
    await page.send('Page.enable');
    await page.send('Page.reload'); // so requests made while loading are seen too
    await sleep(3000);

    check((await page.evaluate("document.getElementById('root').innerText")).includes('Drag & Drop Files'), 'the window is rendered');
    check(await page.evaluate("document.fonts.ready.then(() => [...document.fonts].some(f => f.status === 'loaded'))"), 'the bundled font is loaded');

    const convert = (inputPath, format) => page.evaluate(
      `window.electronAPI.convertFile(${JSON.stringify({ inputPath, outputFolder, format, quality: 80 })})`);
    for (const [input, format] of [
      [path.join(work, 'image.png'), 'webp'],
      [path.join(work, 'image.png'), 'bmp'],
      [path.join(outputFolder, 'image.bmp'), 'jpg'],
      [path.join(work, 'video.mkv'), 'mp4'],
      [path.join(work, 'text.txt'), 'pdf'],
      [path.join(outputFolder, 'text.pdf'), 'docx'],
      [path.join(outputFolder, 'text.docx'), 'txt'],
    ]) {
      const result = await convert(input, format);
      check(result.success && result.outputSize > 0, `${path.basename(input)} -> ${format} ${result.error || ''}`.trim());
    }
    const split = await page.evaluate(`window.electronAPI.splitPdf(${JSON.stringify({
      inputPath: path.join(outputFolder, 'text.pdf'), outputFolder, pagesPerSplit: 1,
    })})`);
    check(split.success && split.partsCreated === 1, 'PDF split');

    const remote = page.requests.filter((url) => !/^(file|data|blob|devtools):/.test(url));
    check(remote.length === 0, `no network requests ${remote.join(' ')}`.trim());
    check(await page.evaluate("fetch('https://example.com').then(() => false, () => true)"), 'the page cannot reach the network');
    page.close();
  } catch (error) {
    console.error(log.slice(-3000));
    throw error;
  } finally {
    const exited = app.exitCode !== null || app.pid === undefined || new Promise((resolve) => app.once('exit', resolve));
    app.kill();
    await Promise.race([exited, sleep(5000)]);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

main().then(() => process.exit(0), (error) => {
  console.error(`Smoke test failed: ${error.message}`);
  process.exit(1);
});
