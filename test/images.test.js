const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { invoke, tempDir, ffmpeg } = require('./helpers');

const WIDTH = 60;
const HEIGHT = 40;
let dir;
let png;
let pixels;

const convert = (inputPath, format, extra = {}) =>
  invoke('convert-file', { inputPath, outputFolder: tempDir('out'), format, quality: 80, ...extra });

async function ok(promise) {
  const result = await promise;
  assert.equal(result.success, true, result.error);
  assert.equal(result.outputSize, fs.statSync(result.outputPath).size);
  assert.ok(result.outputSize > 0);
  return result.outputPath;
}

const rgbAt = async (input, x, y) => {
  const { data, info } = await sharp(input).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [...data.subarray(i, i + 3)];
};
const near = (actual, expected, tolerance = 12) =>
  assert.ok(actual.every((c, i) => Math.abs(c - expected[i]) <= tolerance), `${actual} is not close to ${expected}`);

before(async () => {
  dir = tempDir('images');
  // 2400 different colours: more than a palette can hold
  pixels = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) pixels.set([x * 4, y * 6, 128], (y * WIDTH + x) * 3);
  }
  png = path.join(dir, 'gradient.png');
  await sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }).png().toFile(png);
});

describe('image output formats', () => {
  for (const [format, expected] of [
    ['webp', 'webp'], ['jpg', 'jpeg'], ['jpeg', 'jpeg'], ['png', 'png'],
    ['avif', 'heif'], ['gif', 'gif'], ['tiff', 'tiff'],
  ]) {
    test(`PNG to ${format}`, async () => {
      const file = await ok(convert(png, format));
      assert.equal(path.extname(file), `.${format}`);
      const meta = await sharp(file).metadata();
      assert.equal(meta.format, expected);
      assert.deepEqual([meta.width, meta.height], [WIDTH, HEIGHT]);
      if (format === 'avif') assert.equal(meta.compression, 'av1');
    });
  }

  test('BMP output is a valid 24-bit BMP with the same pixels', async () => {
    const file = await ok(convert(png, 'bmp'));
    const decoded = path.join(dir, 'decoded.png');
    ffmpeg(['-f', 'bmp_pipe', '-i', file, decoded]);
    const raw = await sharp(decoded).removeAlpha().raw().toBuffer();
    assert.ok(raw.equals(pixels));
  });

  test('PNG output is lossless at any quality', async () => {
    const file = await ok(convert(png, 'png', { quality: 85 }));
    assert.ok((await sharp(file).removeAlpha().raw().toBuffer()).equals(pixels));
  });

  test('a lower quality gives a smaller file', async () => {
    const size = async (quality) => fs.statSync(await ok(convert(png, 'jpg', { quality }))).size;
    assert.ok(await size(10) < await size(95));
  });

  test('raster to SVG and image to video are refused', async () => {
    assert.match((await convert(png, 'svg')).error, /vector SVG/);
    assert.match((await convert(png, 'mp4')).error, /Cannot convert an image to MP4/);
  });
});

describe('image input formats', () => {
  test('BMP input', async () => {
    const bmp = await ok(convert(png, 'bmp'));
    const file = await ok(convert(bmp, 'png'));
    assert.ok((await sharp(file).removeAlpha().raw().toBuffer()).equals(pixels));
  });

  test('.tif input and an upper-case extension', async () => {
    const tif = path.join(dir, 'SCAN.TIF');
    await sharp(png).tiff().toFile(tif);
    const file = await ok(convert(tif, 'jpg'));
    assert.equal(path.basename(file), 'SCAN.jpg');
  });

  test('SVG input is rendered to every raster format', async () => {
    const svg = path.join(dir, 'logo.svg');
    fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#f00"/></svg>');
    for (const format of ['png', 'jpg', 'webp', 'avif', 'bmp', 'gif', 'tiff']) {
      const file = await ok(convert(svg, format, { resize: { width: 80, height: 40, maintainAspectRatio: true } }));
      if (format === 'bmp') continue;
      const meta = await sharp(file).metadata();
      assert.deepEqual([meta.width, meta.height], [80, 40]);
      near(await rgbAt(file, 40, 20), [255, 0, 0]);
    }
  });

  test('phone photos keep their orientation', async () => {
    const photo = path.join(dir, 'portrait.jpg');
    await sharp(png).withMetadata({ orientation: 6 }).jpeg().toFile(photo);
    const meta = await sharp(await ok(convert(photo, 'webp'))).metadata();
    assert.deepEqual([meta.width, meta.height], [HEIGHT, WIDTH]);
    assert.ok(!meta.orientation || meta.orientation === 1);
    const resized = await sharp(await ok(convert(photo, 'webp', { resize: { width: 20 } }))).metadata();
    assert.deepEqual([resized.width, resized.height], [20, 30]);
  });

  test('transparent areas become white, not black, in JPG and BMP', async () => {
    const clear = path.join(dir, 'clear.png');
    await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(clear);
    near(await rgbAt(await ok(convert(clear, 'jpg')), 5, 5), [255, 255, 255]);
    const bmp = await ok(convert(clear, 'bmp'));
    near(await rgbAt(await ok(convert(bmp, 'png')), 5, 5), [255, 255, 255]);
  });

  test('animations keep all frames between GIF and WebP', async () => {
    const gif = path.join(dir, 'anim.gif');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=48x32:rate=5:duration=1', gif]);
    const { pages } = await sharp(gif).metadata();
    assert.equal(pages, 5);
    const webp = await ok(convert(gif, 'webp'));
    assert.equal((await sharp(webp).metadata()).pages, 5);
    const small = await sharp(await ok(convert(webp, 'gif', { resize: { width: 24 } }))).metadata();
    assert.equal(small.pages, 5);
    assert.deepEqual([small.width, small.pageHeight ?? small.height], [24, 16]);
    // a still format gets the first frame only
    assert.equal((await sharp(await ok(convert(gif, 'png'))).metadata()).height, 32);
  });

  test('a damaged image fails and leaves no output', async () => {
    const bad = path.join(dir, 'bad.jpg');
    fs.writeFileSync(bad, 'not an image');
    const outputFolder = tempDir('out');
    const result = await convert(bad, 'webp', { outputFolder });
    assert.equal(result.success, false);
    assert.ok(result.error);
    assert.deepEqual(fs.readdirSync(outputFolder), []);
  });

  test('an image edited between two conversions is read again', async () => {
    const file = path.join(dir, 'edited.png');
    const solid = (background) => sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer();
    fs.writeFileSync(file, await solid('#ff0000'));
    near(await rgbAt(await ok(convert(file, 'png')), 2, 2), [255, 0, 0]);
    fs.writeFileSync(file, await solid('#0000ff'));
    near(await rgbAt(await ok(convert(file, 'png')), 2, 2), [0, 0, 255]);
  });
});

describe('image resize', () => {
  const sizeOf = async (resize) => {
    const { width, height } = await sharp(await ok(convert(png, 'webp', { resize }))).metadata();
    return [width, height];
  };

  test('both dimensions, aspect ratio kept or ignored', async () => {
    assert.deepEqual(await sizeOf({ width: 30, height: 30, maintainAspectRatio: true }), [30, 20]);
    assert.deepEqual(await sizeOf({ width: 30, height: 30, maintainAspectRatio: false }), [30, 30]);
  });

  test('a single dimension computes the other one', async () => {
    for (const maintainAspectRatio of [true, false]) {
      assert.deepEqual(await sizeOf({ width: 30, height: null, maintainAspectRatio }), [30, 20]);
      assert.deepEqual(await sizeOf({ width: null, height: 80, maintainAspectRatio }), [120, 80]);
    }
  });
});

describe('output file names', () => {
  test('inputs with the same base name do not overwrite each other', async () => {
    const outputFolder = tempDir('out');
    const other = path.join(tempDir('other'), 'gradient.png');
    fs.copyFileSync(png, other);
    const names = [];
    for (const input of [png, other, png]) names.push(path.basename(await ok(convert(input, 'webp', { outputFolder }))));
    assert.deepEqual(names, ['gradient.webp', 'gradient (1).webp', 'gradient (2).webp']);
  });

  test('concurrent conversions get different names', async () => {
    const outputFolder = tempDir('out');
    const files = await Promise.all([1, 2, 3, 4].map(() => ok(convert(png, 'webp', { outputFolder }))));
    assert.equal(new Set(files).size, 4);
  });

  test('an existing file survives, even when the conversion fails', async () => {
    const outputFolder = tempDir('out');
    const existing = path.join(outputFolder, 'bad.webp');
    fs.writeFileSync(existing, 'precious');
    const bad = path.join(dir, 'bad.png');
    fs.writeFileSync(bad, 'broken');
    assert.equal((await convert(bad, 'webp', { outputFolder })).success, false);
    assert.equal(fs.readFileSync(existing, 'utf8'), 'precious');
    assert.deepEqual(fs.readdirSync(outputFolder), ['bad.webp']);
  });

  test('same folder and same format never touches the source', async () => {
    const outputFolder = tempDir('same');
    const source = path.join(outputFolder, 'photo.png');
    fs.copyFileSync(png, source);
    const original = fs.readFileSync(source);
    assert.equal(path.basename(await ok(convert(source, 'png', { outputFolder }))), 'photo_converted.png');
    assert.equal(path.basename(await ok(convert(source, 'png', { outputFolder }))), 'photo_converted (1).png');
    assert.ok(fs.readFileSync(source).equals(original));
  });

  test('a missing output folder is created; dots, spaces and unicode in names are kept', async () => {
    const input = path.join(dir, 'Meniu ș.v1 final.png');
    fs.copyFileSync(png, input);
    const outputFolder = path.join(tempDir('out'), 'a', 'b');
    assert.equal(await ok(convert(input, 'webp', { outputFolder })), path.join(outputFolder, 'Meniu ș.v1 final.webp'));
  });
});
