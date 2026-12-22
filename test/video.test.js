const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { invoke, tempDir, ffmpeg, probe } = require('./helpers');

let dir;
let clip;

const convert = (inputPath, format, extra = {}, ipc) =>
  invoke('convert-file', { inputPath, outputFolder: tempDir('out'), format, quality: 50, ...extra }, ipc);

async function ok(promise) {
  const result = await promise;
  assert.equal(result.success, true, result.error);
  return result.outputPath;
}

const source = (size, seconds) => [
  '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=10:duration=${seconds}`,
  '-f', 'lavfi', '-i', `sine=duration=${seconds}`,
];

before(() => {
  dir = tempDir('video');
  clip = path.join(dir, 'clip.mp4');
  ffmpeg([...source('64x48', 1), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
});

describe('video output formats', () => {
  for (const [format, video, audio, container] of [
    ['mp4', 'h264', 'aac', /mp4/],
    ['mov', 'h264', 'aac', /mov/],
    ['mkv', 'h264', 'aac', /matroska/],
    ['webm', 'vp9', 'opus', /webm/],
    ['avi', 'mpeg4', 'mp3', /avi/],
  ]) {
    test(`MP4 to ${format}: ${video} + ${audio}`, async () => {
      const info = probe(await ok(convert(clip, format)));
      assert.match(info.container, container);
      assert.equal(info.video, video);
      assert.equal(info.audio, audio);
      assert.equal(info.pixelFormat, 'yuv420p');
      assert.deepEqual([info.width, info.height], [64, 48]);
      assert.ok(Math.abs(info.seconds - 1) < 0.3, `duration ${info.seconds}`);
    });
  }

  test('MP4 to GIF is animated and 480 px wide', async () => {
    const meta = await sharp(await ok(convert(clip, 'gif'))).metadata();
    assert.equal(meta.format, 'gif');
    assert.equal(meta.width, 480);
    assert.ok(meta.pages > 1);
  });

  test('AVI, FLV and WMV input', async () => {
    for (const [name, codecs] of [
      ['in.avi', ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']],
      ['in.flv', ['-c:v', 'flv1', '-c:a', 'libmp3lame', '-ar', '44100']],
      ['in.wmv', ['-c:v', 'wmv2', '-c:a', 'wmav2']],
    ]) {
      const input = path.join(dir, name);
      ffmpeg([...source('64x48', 1), ...codecs, input]);
      assert.equal(probe(await ok(convert(input, 'mp4'))).video, 'h264');
    }
  });

  test('odd dimensions and 4:4:4 input convert to every format', async () => {
    const odd = path.join(dir, 'odd.mkv');
    ffmpeg([...source('65x49', 1), '-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-c:a', 'aac', odd]);
    for (const format of ['mp4', 'mov', 'mkv', 'webm', 'avi']) {
      const info = probe(await ok(convert(odd, format)));
      assert.equal(info.pixelFormat, 'yuv420p');
      if (format !== 'avi') assert.deepEqual([info.width, info.height], [64, 48]);
    }
  });

  test('100% quality still gives a widely playable H.264 profile', async () => {
    assert.equal(probe(await ok(convert(clip, 'mp4', { quality: 100 }))).profile, 'High');
  });

  test('a lower quality gives a smaller file', async () => {
    const size = async (quality) => fs.statSync(await ok(convert(clip, 'mp4', { quality }))).size;
    assert.ok(await size(20) < await size(90));
  });

  test('video to an image or document format is refused', async () => {
    assert.match((await convert(clip, 'webp')).error, /Cannot convert a video to WEBP/);
    assert.match((await convert(clip, 'pdf')).error, /Cannot convert a video to PDF/);
  });
});

describe('video safety and progress', () => {
  test('progress goes up to 100 for the right file', async () => {
    const percents = [];
    await ok(convert(clip, 'webm', {}, {
      onMessage: (channel, data) => {
        assert.equal(channel, 'conversion-progress');
        assert.equal(data.inputPath, clip);
        percents.push(data.percent);
      },
    }));
    assert.equal(percents.at(-1), 100);
    assert.deepEqual(percents, [...percents].sort((a, b) => a - b));
  });

  test('a playlist or concat list renamed to .mp4 is not followed', async () => {
    const outputFolder = tempDir('out');
    for (const [name, content] of [
      ['concat.mp4', `ffconcat version 1.0\nfile '${clip}'\n`],
      ['hls.mkv', `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${clip}\n#EXT-X-ENDLIST\n`],
    ]) {
      const input = path.join(dir, name);
      fs.writeFileSync(input, content);
      const result = await convert(input, 'avi', { outputFolder });
      assert.equal(result.success, false);
      assert.match(result.error, /ffmpeg exited/);
    }
    assert.deepEqual(fs.readdirSync(outputFolder), []);
  });

  test('names that look like options or protocols are plain files', async () => {
    const names = ['-y.mp4', '%d.mp4'];
    if (process.platform !== 'win32') names.push('http:x.mp4');
    for (const name of names) {
      const input = path.join(dir, name);
      fs.copyFileSync(clip, input);
      const file = await ok(convert(input, 'avi'));
      assert.equal(path.basename(file), name.replace('.mp4', '.avi'));
      assert.equal(probe(file).video, 'mpeg4');
    }
  });

  test('cancel stops ffmpeg and removes the partial file', async () => {
    const long = path.join(dir, 'long.mp4');
    ffmpeg([...source('640x480', 60), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', long]);
    const outputFolder = tempDir('out');
    let cancelling;
    const result = await convert(long, 'webm', { outputFolder, quality: 90 }, {
      onMessage: () => { cancelling ??= invoke('cancel-conversion'); },
    });
    assert.deepEqual(await cancelling, { cancelled: 1 });
    assert.deepEqual(result, { success: false, cancelled: true, error: 'Cancelled' });
    assert.deepEqual(fs.readdirSync(outputFolder), []);
    assert.deepEqual(await invoke('cancel-conversion'), { cancelled: 0 });
  });
});
