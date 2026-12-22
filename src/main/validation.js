// Validation of everything the renderer sends over IPC. The renderer is our
// own code, but it is treated as untrusted: a renderer compromise (e.g. a
// malicious file name rendered somewhere) must not turn into arbitrary file
// writes or program execution.
const fs = require('fs');
const path = require('path');

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.svg'];
const VIDEO_EXTENSIONS = ['.mp4', '.avi', '.mov', '.mkv', '.webm', '.flv', '.wmv'];
const DOC_EXTENSIONS = ['.pdf', '.docx', '.txt'];

const IMAGE_OUTPUT_FORMATS = ['webp', 'jpg', 'jpeg', 'png', 'avif', 'bmp', 'svg', 'gif', 'tiff'];
const VIDEO_OUTPUT_FORMATS = ['mp4', 'webm', 'avi', 'mkv', 'mov', 'gif'];
const DOC_OUTPUT_FORMATS = ['pdf', 'docx', 'txt'];

const ALLOWED_OUTPUT_FORMATS = new Set([
  ...IMAGE_OUTPUT_FORMATS, ...VIDEO_OUTPUT_FORMATS, ...DOC_OUTPUT_FORMATS,
]);

// senderUrl: URL of the frame that sent the message; appUrl: our own page
function isTrustedUrl(senderUrl, appUrl) {
  if (!senderUrl) return false;
  try {
    const sender = new URL(senderUrl);
    const app = new URL(appUrl);
    // packaged: file:// (origin is the opaque "null"), so compare the file itself
    if (app.protocol === 'file:') return sender.protocol === 'file:' && sender.pathname === app.pathname;
    return sender.origin === app.origin;
  } catch {
    return false;
  }
}

function requireAbsolutePath(value, what) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || !path.isAbsolute(value)) {
    throw new Error(`Invalid ${what}`);
  }
  return path.resolve(value);
}

function requireExistingFile(value, what = 'input file') {
  const resolved = requireAbsolutePath(value, what);
  let stats;
  try {
    stats = fs.statSync(resolved);
  } catch {
    throw new Error(`${what} does not exist`);
  }
  if (!stats.isFile()) throw new Error(`${what} is not a file`);
  return resolved;
}

// The format ends up in the output file name: a whitelist keeps values like
// "../../x" from writing outside the chosen folder.
function requireOutputFormat(value) {
  const format = String(value || '').toLowerCase();
  if (!ALLOWED_OUTPUT_FORMATS.has(format)) throw new Error(`Unsupported output format: ${format}`);
  return format;
}

function clampQuality(value) {
  const q = Math.round(Number(value ?? NaN));
  if (!Number.isFinite(q)) return 80;
  return Math.min(100, Math.max(1, q));
}

function sanitizeResize(resize) {
  if (!resize || typeof resize !== 'object') return null;
  const dim = (v) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 1 && n <= 16384 ? n : null;
  };
  const width = dim(resize.width);
  const height = dim(resize.height);
  if (!width && !height) return null;
  return { width, height, maintainAspectRatio: Boolean(resize.maintainAspectRatio) };
}

// Only web links and mail drafts go to the OS; never file:, smb:, custom
// protocol handlers etc., which can launch local programs.
// Returns the normalized URL, or null when it must not be opened.
function safeExternalUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') return null;
  return parsed.toString();
}

module.exports = {
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  DOC_EXTENSIONS,
  IMAGE_OUTPUT_FORMATS,
  VIDEO_OUTPUT_FORMATS,
  DOC_OUTPUT_FORMATS,
  isTrustedUrl,
  requireAbsolutePath,
  requireExistingFile,
  requireOutputFormat,
  clampQuality,
  sanitizeResize,
  safeExternalUrl,
};
