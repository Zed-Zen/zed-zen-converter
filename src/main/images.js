const fs = require('fs');
const path = require('path');

// sharp/libvips cannot write BMP, so encode a plain 24-bit BMP from raw RGB.
async function writeBmp(sharpInstance, outputPath) {
  const { data, info } = await sharpInstance
    .flatten({ background: '#ffffff' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowSize * height;
  const out = Buffer.alloc(54 + pixelBytes);
  out.write('BM', 0, 'ascii');
  out.writeUInt32LE(54 + pixelBytes, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22); // positive height = bottom-up rows
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(pixelBytes, 34);
  out.writeInt32LE(2835, 38); // 72 dpi
  out.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const src = (height - 1 - y) * width * 3;
    const dst = 54 + y * rowSize;
    for (let x = 0; x < width; x++) {
      out[dst + x * 3] = data[src + x * 3 + 2];
      out[dst + x * 3 + 1] = data[src + x * 3 + 1];
      out[dst + x * 3 + 2] = data[src + x * 3];
    }
  }
  fs.writeFileSync(outputPath, out);
}

// decodeBmp(inputPath) -> PNG buffer; libvips cannot read BMP either
function createImageConverter({ sharp, decodeBmp }) {
  async function openImage(inputPath, format) {
    const ext = path.extname(inputPath).toLowerCase();
    if (ext === '.svg') return sharp(fs.readFileSync(inputPath), { density: 300 });
    if (ext === '.bmp') return sharp(await decodeBmp(inputPath));
    // keep every frame when both sides can hold an animation
    if ((ext === '.gif' || ext === '.webp') && (format === 'gif' || format === 'webp')) {
      return sharp(inputPath, { animated: true });
    }
    // The output carries no EXIF, so the orientation phones store there has
    // to be applied to the pixels or portrait photos come out sideways.
    return sharp(inputPath).autoOrient();
  }

  async function convertImage(inputPath, outputPath, format, quality, resize = null) {
    if (format === 'svg') {
      if (path.extname(inputPath).toLowerCase() !== '.svg') {
        throw new Error('Cannot convert raster images (PNG, JPG, etc.) to vector SVG format. SVG can only be created from vector sources or through manual tracing.');
      }
      fs.copyFileSync(inputPath, outputPath);
      return;
    }

    let image = await openImage(inputPath, format);

    if (resize) {
      // With a single dimension the other one is always computed from the
      // aspect ratio ("leave empty for auto-calculation" in the UI).
      const exact = resize.width && resize.height && !resize.maintainAspectRatio;
      image = image.resize({
        width: resize.width || null,
        height: resize.height || null,
        fit: exact ? 'fill' : 'inside',
      });
    }

    switch (format) {
      case 'webp':
        image = image.webp({ quality });
        break;
      case 'jpg':
      case 'jpeg':
        // JPEG has no transparency; without this it turns black
        image = image.flatten({ background: '#ffffff' }).jpeg({ quality });
        break;
      case 'png':
        // PNG is offered as lossless. Passing `quality` would make sharp
        // reduce the image to a 256-colour palette.
        image = image.png({ compressionLevel: 9 });
        break;
      case 'avif':
        image = image.avif({ quality });
        break;
      case 'gif':
        image = image.gif();
        break;
      case 'tiff':
        image = image.tiff({ quality });
        break;
      case 'bmp':
        await writeBmp(image, outputPath);
        return;
      default:
        throw new Error(`Cannot convert an image to ${format.toUpperCase()}`);
    }
    await image.toFile(outputPath);
  }

  return { convertImage };
}

module.exports = { createImageConverter };
