const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const v = require('../src/main/validation');
const { invoke, tempDir } = require('./helpers');

describe('validation helpers', () => {
  test('clampQuality keeps 1-100 and falls back to 80', () => {
    assert.equal(v.clampQuality(55), 55);
    assert.equal(v.clampQuality('70'), 70);
    assert.equal(v.clampQuality(54.6), 55);
    assert.equal(v.clampQuality(0), 1);
    assert.equal(v.clampQuality(-5), 1);
    assert.equal(v.clampQuality(1e9), 100);
    for (const bad of [undefined, null, NaN, Infinity, 'high', {}]) assert.equal(v.clampQuality(bad), 80);
  });

  test('sanitizeResize drops unusable dimensions', () => {
    assert.deepEqual(v.sanitizeResize({ width: '100', height: 50.4, maintainAspectRatio: 1 }),
      { width: 100, height: 50, maintainAspectRatio: true });
    assert.deepEqual(v.sanitizeResize({ width: 100, height: 20000 }),
      { width: 100, height: null, maintainAspectRatio: false });
    for (const bad of [null, 'x', {}, { width: 0, height: -1 }, { width: 'abc' }]) {
      assert.equal(v.sanitizeResize(bad), null);
    }
  });

  test('requireOutputFormat accepts known formats in any case only', () => {
    assert.equal(v.requireOutputFormat('WebP'), 'webp');
    for (const bad of ['../../evil', 'exe', '', null, undefined, 'png/../x']) {
      assert.throws(() => v.requireOutputFormat(bad), /Unsupported output format/);
    }
  });

  test('safeExternalUrl allows https and mailto only', () => {
    assert.equal(v.safeExternalUrl('https://zed-zen.com'), 'https://zed-zen.com/');
    assert.ok(v.safeExternalUrl('mailto:a@example.com'));
    for (const bad of ['http://example.com', 'file:///etc/passwd', 'smb://host/x', 'javascript:alert(1)', 'nope', null]) {
      assert.equal(v.safeExternalUrl(bad), null);
    }
  });

  test('isTrustedUrl matches our own page only', () => {
    const packaged = 'file:///opt/ZED-ZEN Media Converter/index.html';
    assert.equal(v.isTrustedUrl('file:///opt/ZED-ZEN%20Media%20Converter/index.html', packaged), true);
    assert.equal(v.isTrustedUrl('file:///opt/ZED-ZEN%20Media%20Converter/index.html#x', packaged), true);
    assert.equal(v.isTrustedUrl('file:///tmp/evil.html', packaged), false);
    assert.equal(v.isTrustedUrl('https://evil.example/index.html', packaged), false);
    assert.equal(v.isTrustedUrl('http://localhost:3000/main_window', 'http://localhost:3000/main_window'), true);
    assert.equal(v.isTrustedUrl('http://localhost:4000/main_window', 'http://localhost:3000/main_window'), false);
    assert.equal(v.isTrustedUrl(undefined, packaged), false);
  });
});

describe('IPC handlers reject bad requests', () => {
  const dir = tempDir();
  const out = tempDir('out');
  const text = path.join(dir, 'note.txt');
  fs.writeFileSync(text, 'hello');
  const convert = (options, extra) => invoke('convert-file', { inputPath: text, outputFolder: out, format: 'pdf', ...options }, extra);

  test('messages from another page', async () => {
    const url = 'https://evil.example/';
    assert.match((await convert({}, { url })).error, /Untrusted IPC sender/);
    assert.match((await invoke('split-pdf', { inputPath: text, outputFolder: out, pagesPerSplit: 1 }, { url })).error, /Untrusted/);
    assert.match((await invoke('get-pdf-page-count', text, { url })).error, /Untrusted/);
    await assert.rejects(invoke('get-file-info', text, { url }), /Untrusted/);
    await assert.rejects(invoke('cancel-conversion', undefined, { url }), /Untrusted/);
  });

  test('missing or malformed options', async () => {
    for (const options of [undefined, null, 'x']) {
      assert.match((await invoke('convert-file', options)).error, /Invalid options/);
      assert.match((await invoke('split-pdf', options)).error, /Invalid options/);
    }
  });

  test('relative, missing, NUL and directory input paths', async () => {
    assert.match((await convert({ inputPath: 'note.txt' })).error, /Invalid input file/);
    assert.match((await convert({ inputPath: `${text}\0.png` })).error, /Invalid input file/);
    assert.match((await convert({ inputPath: ['x'] })).error, /Invalid input file/);
    assert.match((await convert({ inputPath: path.join(dir, 'gone.txt') })).error, /does not exist/);
    assert.match((await convert({ inputPath: dir })).error, /is not a file/);
  });

  test('relative output folder and output formats that are not on the list', async () => {
    assert.match((await convert({ outputFolder: 'out' })).error, /Invalid output folder/);
    assert.match((await convert({ format: '../../evil' })).error, /Unsupported output format/);
    assert.match((await convert({ format: 'exe' })).error, /Unsupported output format/);
  });

  test('unsupported file types, with a hint for .doc', async () => {
    const zip = path.join(dir, 'a.zip');
    const doc = path.join(dir, 'a.doc');
    fs.writeFileSync(zip, 'x');
    fs.writeFileSync(doc, 'x');
    assert.match((await convert({ inputPath: zip })).error, /Unsupported file type/);
    assert.match((await convert({ inputPath: doc })).error, /\.docx/);
  });

  test('none of the rejected requests left a file behind', () => {
    assert.deepEqual(fs.readdirSync(out), []);
  });

  test('get-file-info describes a file', async () => {
    assert.deepEqual(await invoke('get-file-info', text), { name: 'note.txt', size: 5, path: text, ext: '.txt' });
  });
});
