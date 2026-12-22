const fs = require('fs');
const path = require('path');

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Pick an output name that does not exist yet and create it empty, so two
// inputs with the same base name (a/photo.jpg + b/photo.png -> photo.webp) or
// an older result in the folder are never overwritten: photo.webp,
// photo (1).webp, ... The 'wx' flag makes check + create one atomic step.
//
// Same folder + same format (e.g. JPG -> JPG to compress/resize) uses
// <name>_converted: writing over the source would destroy the input that is
// still being read.
function reserveOutputPath(outputFolder, inputPath, format) {
  fs.mkdirSync(outputFolder, { recursive: true });
  let baseName = path.basename(inputPath, path.extname(inputPath));
  if (samePath(path.join(outputFolder, `${baseName}.${format}`), inputPath)) baseName += '_converted';

  for (let n = 0; ; n++) {
    const candidate = path.join(outputFolder, `${baseName}${n ? ` (${n})` : ''}.${format}`);
    try {
      fs.closeSync(fs.openSync(candidate, 'wx'));
      return candidate;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

// Base name for a numbered set (<base>_part1.pdf ... <base>_partN.pdf) such
// that no file of the set exists yet.
function freePartsBaseName(outputFolder, baseName, parts, extension) {
  for (let n = 0; ; n++) {
    const candidate = n ? `${baseName} (${n})` : baseName;
    let taken = false;
    for (let part = 1; part <= parts && !taken; part++) {
      taken = fs.existsSync(path.join(outputFolder, `${candidate}_part${part}${extension}`));
    }
    if (!taken) return candidate;
  }
}

module.exports = { reserveOutputPath, freePartsBaseName };
