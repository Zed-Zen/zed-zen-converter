// Runs the real IPC handlers with a fake ipcMain, so the suite needs neither
// Electron nor a display. All fixtures are generated in a temp folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { after } = require('node:test');
const sharp = require('sharp');
const ffmpegPath = require('ffmpeg-static');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { registerConversionHandlers } = require('../src/main/conversion-ipc');
const { isTrustedUrl } = require('../src/main/validation');

const APP_URL = 'file:///app/renderer/main_window/index.html';

const handlers = new Map();
registerConversionHandlers({
  ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  sharp,
  ffmpegPath,
  assertTrustedSender: (event) => {
    if (!isTrustedUrl(event.senderFrame.url, APP_URL)) throw new Error('Untrusted IPC sender');
  },
});

// Same signature as window.electronAPI.*, plus the messages sent back
function invoke(channel, payload, { url = APP_URL, onMessage = () => {} } = {}) {
  const event = {
    senderFrame: { url },
    sender: { isDestroyed: () => false, send: (name, data) => onMessage(name, data) },
  };
  return handlers.get(channel)(event, payload);
}

// The handlers log every failure; the tests assert on the returned error
console.error = () => {};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zedzen-test-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let dirs = 0;
function tempDir(name = 'dir') {
  const dir = path.join(root, `${name}-${++dirs}`);
  fs.mkdirSync(dir);
  return dir;
}

function ffmpeg(args) {
  const result = spawnSync(ffmpegPath, ['-hide_banner', '-nostdin', '-y', ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stderr;
}

// Codec, pixel format, size and duration as ffmpeg itself reads them back
function probe(file) {
  const { stderr } = spawnSync(ffmpegPath, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const video = /Video: (\w+)(?: \(([^)]*)\))?.*?, (\w+)(?:\([^)]*\))?, (\d+)x(\d+)/.exec(stderr);
  const audio = /Audio: (\w+)/.exec(stderr);
  const duration = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
  return {
    container: /Input #0, ([^ ]+), from/.exec(stderr)?.[1],
    video: video?.[1],
    profile: video?.[2],
    pixelFormat: video?.[3],
    width: Number(video?.[4]),
    height: Number(video?.[5]),
    audio: audio?.[1],
    seconds: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : NaN,
  };
}

async function makePdf(file, pageTexts) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  pageTexts.forEach((text, i) => {
    // a different width per page makes pages recognizable after a split
    const page = doc.addPage([300 + i, 400]);
    if (text) page.drawText(text, { x: 20, y: 350, size: 12, font });
  });
  fs.writeFileSync(file, await doc.save());
}

module.exports = { APP_URL, invoke, tempDir, ffmpeg, probe, makePdf };
