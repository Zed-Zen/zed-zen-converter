const fs = require('fs');
const path = require('path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { PDFParse } = require('pdf-parse');
const mammoth = require('mammoth');
const { Document, Packer, Paragraph, TextRun } = require('docx');
const { freePartsBaseName } = require('./output-path');

// ============= READING TEXT =============

// Text files on Windows are often UTF-16 or a legacy code page, not UTF-8.
function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer); // also drops a UTF-8 BOM
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

async function readPdfText(inputPath) {
  // pdf-parse v2, current pdf.js
  const parser = new PDFParse({ data: fs.readFileSync(inputPath) });
  let text;
  try {
    text = (await parser.getText({ pageJoiner: '' })).text.trim();
  } finally {
    await parser.destroy();
  }
  if (!text) {
    throw new Error('No text found in this PDF. Scanned pages are images and need OCR, which is not supported.');
  }
  return text;
}

async function readText(inputPath) {
  switch (path.extname(inputPath).toLowerCase()) {
    case '.pdf':
      return readPdfText(inputPath);
    case '.docx':
      return (await mammoth.extractRawText({ path: inputPath })).value;
    case '.txt':
      return decodeText(fs.readFileSync(inputPath));
    default:
      throw new Error('Unsupported document type');
  }
}

// ============= WRITING TEXT =============

async function textToDocx(text, outputPath) {
  const clean = text
    .replace(/\r\n?/g, '\n')
    .toWellFormed()
    // control characters are not allowed in XML: Word reports the file as corrupt
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');

  const paragraphs = clean.split('\n\n').map((para) => new Paragraph({
    // a newline inside a text run is shown as a space, so use real line breaks
    children: para.trim().split('\n').map((line, i) => new TextRun({ text: line, break: i ? 1 : 0 })),
    spacing: { after: 200 },
  }));
  const doc = new Document({ sections: [{ properties: {}, children: paragraphs }] });
  fs.writeFileSync(outputPath, await Packer.toBuffer(doc));
}

// Lay plain text out on A4 pages. Wraps long lines instead of cutting them,
// starts a new page when the current one is full, and replaces characters the
// standard Helvetica font cannot encode (WinAnsi) instead of throwing.
async function textToPdf(text, outputPath) {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const encodable = new Set(font.getCharacterSet());
  const fontSize = 12;
  const lineHeight = 20;
  const margin = 50;
  const pageSize = [595, 842];
  const maxWidth = pageSize[0] - 2 * margin;

  const clean = (line) => Array.from(line.replace(/\t/g, '    '))
    .map((ch) => (encodable.has(ch.codePointAt(0)) ? ch : '?'))
    .join('');

  const wrap = (line) => {
    const out = [];
    let current = '';
    for (const word of line.split(/(\s+)/)) {
      const candidate = current + word;
      if (current && font.widthOfTextAtSize(candidate, fontSize) > maxWidth) {
        out.push(current.trimEnd());
        current = word.trimStart();
      } else {
        current = candidate;
      }
      // a single word wider than the page: hard-break it
      while (font.widthOfTextAtSize(current, fontSize) > maxWidth && current.length > 1) {
        let cut = current.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(current.slice(0, cut), fontSize) > maxWidth) cut--;
        out.push(current.slice(0, cut));
        current = current.slice(cut);
      }
    }
    out.push(current);
    return out;
  };

  let page = pdfDoc.addPage(pageSize);
  let yPosition = page.getSize().height - margin;

  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    for (const line of wrap(clean(rawLine))) {
      if (yPosition < margin) {
        page = pdfDoc.addPage(pageSize);
        yPosition = page.getSize().height - margin;
      }
      if (line) {
        page.drawText(line, { x: margin, y: yPosition, size: fontSize, font, color: rgb(0, 0, 0) });
      }
      yPosition -= lineHeight;
    }
  }

  fs.writeFileSync(outputPath, await pdfDoc.save());
}

const writers = {
  pdf: textToPdf,
  docx: textToDocx,
  txt: async (text, outputPath) => fs.writeFileSync(outputPath, text, 'utf8'),
};

async function convertDocument(inputPath, outputPath, format) {
  const from = path.extname(inputPath).slice(1).toLowerCase();
  const write = writers[format];
  if (!write || from === format) {
    throw new Error(`Conversion from .${from} to ${format} not supported`);
  }
  try {
    await write(await readText(inputPath), outputPath);
  } catch (error) {
    throw new Error(`${from.toUpperCase()} to ${format.toUpperCase()} conversion failed: ${error.message}`, { cause: error });
  }
}

// ============= PDF SPLIT =============

async function loadPdf(inputPath) {
  const bytes = fs.readFileSync(inputPath);
  try {
    return await PDFDocument.load(bytes);
  } catch (error) {
    if (/encrypted/i.test(error.message)) {
      throw new Error('This PDF is password-protected or encrypted and cannot be split', { cause: error });
    }
    throw error;
  }
}

async function splitPdf(inputPath, outputFolder, pagesPerSplit) {
  const size = Number(pagesPerSplit);
  const written = [];
  try {
    if (!Number.isInteger(size) || size < 1) {
      // 0 / NaN would make the loop below never advance
      throw new Error('Pages per part must be a whole number of at least 1');
    }
    const pdfDoc = await loadPdf(inputPath);
    const totalPages = pdfDoc.getPageCount();
    const partsCount = Math.ceil(totalPages / size);

    fs.mkdirSync(outputFolder, { recursive: true });
    const baseName = freePartsBaseName(
      outputFolder, path.basename(inputPath, path.extname(inputPath)), partsCount, '.pdf');
    const parts = [];

    for (let part = 1; part <= partsCount; part++) {
      const startPage = (part - 1) * size;
      const endPage = Math.min(startPage + size, totalPages);

      const newPdf = await PDFDocument.create();
      const pages = await newPdf.copyPages(pdfDoc,
        Array.from({ length: endPage - startPage }, (_, i) => startPage + i));
      pages.forEach((page) => newPdf.addPage(page));

      const outputPath = path.join(outputFolder, `${baseName}_part${part}.pdf`);
      const bytes = await newPdf.save();
      // wx: fail instead of overwriting a file that appeared meanwhile
      const fd = fs.openSync(outputPath, 'wx');
      written.push(outputPath);
      try {
        fs.writeFileSync(fd, bytes);
      } finally {
        fs.closeSync(fd);
      }
      parts.push({ part, pages: `${startPage + 1}-${endPage}`, path: outputPath });
    }

    return { success: true, totalPages, partsCreated: parts.length, parts };
  } catch (error) {
    // e.g. disk full half way: do not leave an incomplete set behind
    for (const file of written) fs.rmSync(file, { force: true });
    throw new Error(`PDF split failed: ${error.message}`, { cause: error });
  }
}

async function getPdfPageCount(inputPath) {
  return (await loadPdf(inputPath)).getPageCount();
}

module.exports = { convertDocument, decodeText, splitPdf, getPdfPageCount };
