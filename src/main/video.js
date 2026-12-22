const { spawn } = require('child_process');

// ffmpeg is spawned directly (argument array, no shell). Input files are
// untrusted, so the demuxers and protocols ffmpeg may use are restricted to
// the container formats the app accepts: a renamed HLS playlist or concat list
// cannot make ffmpeg open URLs or other local files.
const FFMPEG_INPUT_FORMATS = 'mov,mp4,matroska,webm,avi,flv,asf';

// 4:2:0 needs even dimensions (screen recordings and cropped clips often have
// odd ones); most players only support 8-bit 4:2:0.
const YUV420 = ['-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0', '-pix_fmt', 'yuv420p'];

function videoCodecArgs(format, quality) {
  // CRF 0 is x264's lossless mode, which uses a profile that browsers,
  // QuickTime and most TVs cannot play: 100% quality maps to CRF 1.
  const crf = Math.max(1, Math.round(51 - (quality / 100) * 51));
  const preset = 'veryfast';
  const threads = '0'; // 0 = auto-detect CPU cores

  switch (format) {
    case 'mp4':
    case 'mkv':
    case 'mov':
      return [...YUV420, '-c:v', 'libx264', '-crf', String(crf), '-preset', preset, '-threads', threads,
        '-c:a', 'aac', '-b:a', '128k'];
    case 'webm':
      return [...YUV420, '-c:v', 'libvpx-vp9', '-crf', String(crf), '-b:v', '0', '-threads', threads,
        '-speed', '4', '-c:a', 'libopus', '-b:a', '128k'];
    case 'avi':
      return ['-c:v', 'mpeg4', '-q:v', String(Math.round((100 - quality) / 10) + 1), '-threads', threads,
        '-c:a', 'libmp3lame', '-b:a', '128k'];
    case 'gif':
      return ['-vf', 'fps=15,scale=480:-1:flags=lanczos', '-c:v', 'gif'];
    default:
      return null;
  }
}

function parseTimestamp(h, m, s) {
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

function createVideoConverter({ ffmpegPath }) {
  // ffmpeg processes that are still running, so they can be cancelled
  const active = new Set();

  // Runs ffmpeg; resolves on exit code 0. Callers own the output file and
  // delete it when this rejects.
  function runFfmpeg(args, { onStdout, onStderr } = {}) {
    return new Promise((resolve, reject) => {
      if (!ffmpegPath) {
        reject(new Error('FFmpeg is not available for this platform'));
        return;
      }
      const child = spawn(ffmpegPath, ['-hide_banner', '-nostdin', '-nostats', '-y', ...args], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      active.add(child);

      let stderrTail = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-4000);
        if (onStderr) onStderr(stderrTail);
      });
      child.stdout.on('data', (chunk) => {
        if (onStdout) onStdout(chunk);
      });

      child.on('error', (err) => {
        active.delete(child);
        reject(err);
      });
      child.on('close', (code, signal) => {
        active.delete(child);
        if (child.cancelled) {
          const err = new Error('Conversion cancelled');
          err.cancelled = true;
          reject(err);
        } else if (code === 0) {
          resolve();
        } else {
          const lastLines = stderrTail.trim().split('\n').slice(-3).join('\n');
          reject(new Error(`ffmpeg exited with ${signal || `code ${code}`}: ${lastLines}`));
        }
      });
    });
  }

  async function convertVideo(inputPath, outputPath, format, quality, onProgress) {
    const codecArgs = videoCodecArgs(format, quality);
    if (!codecArgs) throw new Error(`Cannot convert a video to ${format.toUpperCase()}`);

    const args = [
      '-protocol_whitelist', 'file',
      '-format_whitelist', FFMPEG_INPUT_FORMATS,
      // file: keeps names like "C:\..." or "x:y" from being read as protocols
      '-i', `file:${inputPath}`,
      ...codecArgs,
      '-progress', 'pipe:1',
      `file:${outputPath}`,
    ];

    let durationSec = 0;
    let lastPercent = -1;
    let stdoutBuf = '';

    await runFfmpeg(args, {
      onStderr: (text) => {
        if (durationSec) return;
        const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
        if (m) durationSec = parseTimestamp(m[1], m[2], m[3]);
      },
      onStdout: (chunk) => {
        stdoutBuf += chunk; // key=value lines, plain ASCII
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop();
        for (const line of lines) {
          const [key, value] = line.trim().split('=');
          if (key !== 'out_time_us' || durationSec <= 0) continue;
          const us = Number(value);
          if (!Number.isFinite(us) || us < 0) continue;
          const percent = Math.min(99, Math.floor((us / 1e6 / durationSec) * 100));
          if (percent !== lastPercent) {
            lastPercent = percent;
            if (onProgress) onProgress(percent);
          }
        }
      },
    });
    if (onProgress) onProgress(100);
  }

  // BMP file -> PNG buffer, for the image pipeline
  async function decodeBmp(inputPath) {
    const chunks = [];
    await runFfmpeg([
      '-protocol_whitelist', 'file',
      '-format_whitelist', 'bmp_pipe',
      '-f', 'bmp_pipe',
      '-i', `file:${inputPath}`,
      '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
    ], { onStdout: (chunk) => chunks.push(chunk) });
    return Buffer.concat(chunks);
  }

  function cancelAll() {
    let count = 0;
    for (const child of active) {
      child.cancelled = true;
      child.kill('SIGKILL');
      count++;
    }
    return count;
  }

  return { convertVideo, decodeBmp, cancelAll };
}

module.exports = { createVideoConverter };
