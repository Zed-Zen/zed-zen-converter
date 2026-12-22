const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mammoth = require('mammoth');
const { PDFDocument } = require('pdf-lib');
const { PDFParse } = require('pdf-parse');
const { invoke, tempDir, makePdf } = require('./helpers');

let dir;

const convert = (inputPath, format, outputFolder = tempDir('out')) =>
  invoke('convert-file', { inputPath, outputFolder, format });

async function ok(promise) {
  const result = await promise;
  assert.equal(result.success, true, result.error);
  return result.outputPath;
}

async function pdfText(file) {
  const parser = new PDFParse({ data: fs.readFileSync(file) });
  try {
    const { text, total } = await parser.getText({ pageJoiner: '' });
    return { text, total };
  } finally {
    await parser.destroy();
  }
}

function write(name, content) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

before(() => { dir = tempDir('docs'); });

describe('document conversion', () => {
  test('TXT to PDF: wraps, paginates and keeps all text', async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `Line ${i + 1}`);
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    const { text, total } = await pdfText(await ok(convert(write('long.txt', [...lines, long].join('\r\n')), 'pdf')));
    assert.equal(total, 3);
    for (const expected of ['Line 1', 'Line 38', 'Line 39', 'Line 100', 'word0', 'word59']) assert.ok(text.includes(expected), expected);
  });

  test('TXT to PDF: characters Helvetica lacks become "?" instead of failing', async () => {
    const { text } = await pdfText(await ok(convert(write('ro.txt', 'Ciorbă â î ș €'), 'pdf')));
    assert.match(text, /Ciorb\? â î \? €/);
  });

  test('TXT saved by Windows editors (UTF-8 BOM, UTF-16, Windows-1252)', async () => {
    const utf16 = Buffer.from('﻿Café menu', 'utf16le');
    for (const [name, content] of [
      ['bom.txt', '﻿Café menu'],
      ['utf16le.txt', utf16],
      ['utf16be.txt', Buffer.from(utf16).swap16()],
      ['ansi.txt', Buffer.from('Café menu', 'latin1')],
    ]) {
      const { text } = await pdfText(await ok(convert(write(name, content), 'pdf')));
      assert.equal(text.trim(), 'Café menu', name);
    }
  });

  test('TXT to DOCX keeps paragraphs, line breaks and unicode', async () => {
    const file = await ok(convert(write('menu.txt', 'Meniu ș ț\nCiorbă\n\nDesert <&> \u0001\u000cend'), 'docx'));
    const { value } = await mammoth.extractRawText({ path: file });
    assert.match(value, /Meniu ș ț/);
    assert.match(value, /Desert <&> end/);
    const { value: html } = await mammoth.convertToHtml({ path: file });
    assert.equal(html, '<p>Meniu ș ț<br />Ciorbă</p><p>Desert &lt;&amp;&gt; end</p>');
  });

  test('DOCX to PDF and DOCX to TXT', async () => {
    const docx = await ok(convert(write('source.txt', 'First paragraph\n\nSecond paragraph'), 'docx'));
    const { text } = await pdfText(await ok(convert(docx, 'pdf')));
    assert.match(text, /First paragraph[\s\S]*Second paragraph/);
    assert.match(fs.readFileSync(await ok(convert(docx, 'txt')), 'utf8'), /First paragraph\s+Second paragraph/);
  });

  test('PDF to DOCX and PDF to TXT', async () => {
    const pdf = path.join(dir, 'two.pdf');
    await makePdf(pdf, ['Hello page one', 'Hello page two']);
    const { value } = await mammoth.extractRawText({ path: await ok(convert(pdf, 'docx')) });
    assert.match(value, /Hello page one[\s\S]*Hello page two/);
    assert.match(fs.readFileSync(await ok(convert(pdf, 'txt')), 'utf8'), /Hello page one[\s\S]*Hello page two/);
  });

  test('a PDF without text reports it instead of producing an empty document', async () => {
    const pdf = path.join(dir, 'scan.pdf');
    await makePdf(pdf, ['']);
    const outputFolder = tempDir('out');
    assert.match((await convert(pdf, 'docx', outputFolder)).error, /No text found/);
    assert.deepEqual(fs.readdirSync(outputFolder), []);
  });

  test('damaged files and unsupported pairs fail without output', async () => {
    const outputFolder = tempDir('out');
    const txt = write('plain.txt', 'x');
    for (const [input, format, error] of [
      [write('bad.pdf', 'nope'), 'docx', /PDF to DOCX conversion failed/],
      [write('bad.docx', 'nope'), 'pdf', /DOCX to PDF conversion failed/],
      [txt, 'txt', /not supported/],
      [txt, 'png', /not supported/],
    ]) {
      const result = await convert(input, format, outputFolder);
      assert.equal(result.success, false);
      assert.match(result.error, error);
    }
    assert.deepEqual(fs.readdirSync(outputFolder), []);
  });
});

describe('PDF split', () => {
  let pdf;
  before(async () => {
    pdf = path.join(dir, 'Report.PDF');
    await makePdf(pdf, ['1', '2', '3', '4', '5']);
  });
  const split = (outputFolder, pagesPerSplit, inputPath = pdf) =>
    invoke('split-pdf', { inputPath, outputFolder, pagesPerSplit });

  test('page count', async () => {
    assert.deepEqual(await invoke('get-pdf-page-count', pdf), { success: true, pageCount: 5 });
    assert.equal((await invoke('get-pdf-page-count', write('broken.pdf', 'nope'))).success, false);
  });

  test('every page ends up in exactly one part, in order', async () => {
    const outputFolder = path.join(tempDir('out'), 'new');
    const result = await split(outputFolder, 2);
    assert.equal(result.success, true, result.error);
    assert.equal(result.totalPages, 5);
    assert.deepEqual(result.parts.map((p) => [path.basename(p.path), p.pages]),
      [['Report_part1.pdf', '1-2'], ['Report_part2.pdf', '3-4'], ['Report_part3.pdf', '5-5']]);
    const widths = [];
    for (const part of result.parts) {
      const doc = await PDFDocument.load(fs.readFileSync(part.path));
      widths.push(...doc.getPages().map((p) => p.getWidth()));
    }
    assert.deepEqual(widths, [300, 301, 302, 303, 304]);
  });

  test('a second split gets its own set of names', async () => {
    const outputFolder = tempDir('out');
    await split(outputFolder, 3);
    const first = fs.readFileSync(path.join(outputFolder, 'Report_part1.pdf'));
    const again = await split(outputFolder, 4);
    assert.deepEqual(again.parts.map((p) => path.basename(p.path)), ['Report (1)_part1.pdf', 'Report (1)_part2.pdf']);
    assert.ok(fs.readFileSync(path.join(outputFolder, 'Report_part1.pdf')).equals(first));
  });

  test('invalid part sizes are refused', async () => {
    const outputFolder = tempDir('out');
    for (const size of [0, -1, 1.5, NaN, undefined, 'x']) {
      assert.match((await split(outputFolder, size)).error, /at least 1/);
    }
    assert.deepEqual(fs.readdirSync(outputFolder), []);
  });
});
