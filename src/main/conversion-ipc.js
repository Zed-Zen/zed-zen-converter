// IPC handlers for everything that reads or writes user files. They take
// `ipcMain` and the native tools as arguments and do not import electron, so
// the test suite can call them without a display.
const fs = require('fs');
const path = require('path');
const { createImageConverter } = require('./images');
const { createVideoConverter } = require('./video');
const { convertDocument, splitPdf, getPdfPageCount } = require('./documents');
const { reserveOutputPath } = require('./output-path');
const {
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  DOC_EXTENSIONS,
  requireAbsolutePath,
  requireExistingFile,
  requireOutputFormat,
  clampQuality,
  sanitizeResize,
} = require('./validation');

function requireOptions(options) {
  if (!options || typeof options !== 'object') throw new Error('Invalid options');
  return options;
}

// assertTrustedSender(event) throws when the message is not from our own page
function registerConversionHandlers({ ipcMain, sharp, ffmpegPath, assertTrustedSender }) {
  // libvips keeps recently read files open and cached, which on Windows stops
  // the user from moving or deleting a source file after converting it.
  sharp.cache(false);

  const video = createVideoConverter({ ffmpegPath });
  const images = createImageConverter({ sharp, decodeBmp: video.decodeBmp });

  ipcMain.handle('get-file-info', async (event, filePath) => {
    assertTrustedSender(event);
    const resolved = requireExistingFile(filePath, 'file');
    return {
      name: path.basename(resolved),
      size: fs.statSync(resolved).size,
      path: resolved,
      ext: path.extname(resolved).toLowerCase(),
    };
  });

  ipcMain.handle('convert-file', async (event, rawOptions) => {
    let outputPath;
    try {
      assertTrustedSender(event);
      const options = requireOptions(rawOptions);
      const inputPath = requireExistingFile(options.inputPath);
      const outputFolder = requireAbsolutePath(options.outputFolder, 'output folder');
      const format = requireOutputFormat(options.format);
      const quality = clampQuality(options.quality);
      const resize = sanitizeResize(options.resize);

      const ext = path.extname(inputPath).toLowerCase();
      let convert;
      if (IMAGE_EXTENSIONS.includes(ext)) {
        convert = () => images.convertImage(inputPath, outputPath, format, quality, resize);
      } else if (VIDEO_EXTENSIONS.includes(ext)) {
        const { sender } = event;
        convert = () => video.convertVideo(inputPath, outputPath, format, quality, (percent) => {
          if (!sender.isDestroyed()) sender.send('conversion-progress', { inputPath, percent });
        });
      } else if (DOC_EXTENSIONS.includes(ext)) {
        convert = () => convertDocument(inputPath, outputPath, format);
      } else if (ext === '.doc') {
        throw new Error('Legacy .doc files are not supported. Save the document as .docx first.');
      } else {
        throw new Error('Unsupported file type');
      }

      outputPath = reserveOutputPath(outputFolder, inputPath, format);
      await convert();
      return { success: true, outputPath, outputSize: fs.statSync(outputPath).size };
    } catch (error) {
      // the reserved name was created by us: never leave a partial file behind
      if (outputPath) {
        await fs.promises.rm(outputPath, { force: true, maxRetries: 3 })
          .catch((err) => console.error('Could not delete partial output:', err));
      }
      if (error.cancelled) return { success: false, cancelled: true, error: 'Cancelled' };
      console.error('Conversion error:', error);
      return { success: false, error: error.message || 'Conversion failed' };
    }
  });

  ipcMain.handle('cancel-conversion', async (event) => {
    assertTrustedSender(event);
    return { cancelled: video.cancelAll() };
  });

  ipcMain.handle('split-pdf', async (event, rawOptions) => {
    try {
      assertTrustedSender(event);
      const options = requireOptions(rawOptions);
      const inputPath = requireExistingFile(options.inputPath, 'PDF file');
      const outputFolder = requireAbsolutePath(options.outputFolder, 'output folder');
      return await splitPdf(inputPath, outputFolder, options.pagesPerSplit);
    } catch (error) {
      console.error('PDF split error:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('get-pdf-page-count', async (event, filePath) => {
    try {
      assertTrustedSender(event);
      return { success: true, pageCount: await getPdfPageCount(requireExistingFile(filePath, 'PDF file')) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  return { cancelAll: video.cancelAll };
}

module.exports = { registerConversionHandlers };
