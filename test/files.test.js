import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {LIMITS, absoluteAssetRefs, checkFiles, collectFiles, hashFiles} from '../src/files.js';
import {makeTree} from './helpers.js';

describe('file collection', () => {
  it('collects files with / paths and skips dotfiles, dot-folders, node_modules and share.json', () => {
    const root = makeTree({
      'index.html': '<title>x</title>',
      'assets/app.js': 'js',
      'assets/img/logo.png': 'png',
      '.env': 'secret',
      '.github/workflows/share.yml': 'yml',
      'assets/.DS_Store': 'x',
      'node_modules/lib/index.js': 'x',
      'sub/node_modules/x.js': 'x',
      'share.json': '{}',
      'sub/share.json': '{}',
    });
    const paths = collectFiles(root).map(f => f.path);
    assert.deepEqual(paths, ['assets/app.js', 'assets/img/logo.png', 'index.html', 'sub/share.json']);
  });
  it('records sizes and sha256 hashes', async () => {
    const root = makeTree({'index.html': 'hello'});
    const [f] = await hashFiles(collectFiles(root));
    assert.equal(f.size, 5);
    assert.equal(f.sha256, createHash('sha256').update('hello').digest('hex'));
    assert.equal(f.full, join(root, 'index.html'));
  });
  it('follows linked files but skips linked folders', () => {
    const root = makeTree({'index.html': 'x', 'real/a.txt': 'a'});
    symlinkSync(join(root, 'real'), join(root, 'loop'));
    symlinkSync(join(root, 'real/a.txt'), join(root, 'b.txt'));
    const skipped = [];
    const paths = collectFiles(root, {onSkip: (p, why) => skipped.push(why)}).map(f => f.path);
    assert.deepEqual(paths, ['b.txt', 'index.html', 'real/a.txt']);
    assert.deepEqual(skipped, ['linked folder']);
  });
});

describe('limits', () => {
  const file = (path, size) => ({path, size, full: path});
  it('requires index.html at the top', () => {
    assert.throws(() => checkFiles([file('docs/index.html', 1)], {outputLabel: 'dist/'}), /no index.html at the top of dist\//);
  });
  it('limits the file count, file size and total size', () => {
    const many = Array.from({length: LIMITS.files + 1}, (_, i) => file(i ? `f${i}` : 'index.html', 1));
    assert.throws(() => checkFiles(many), /Too many files: 2001/);
    assert.throws(() => checkFiles([file('index.html', 1), file('talk.mp4', 30 * 1048576)]), /talk.mp4 is 30.0 MB; files can be at most 25 MB/);
    const big = Array.from({length: 11}, (_, i) => file(i ? `v${i}.mp4` : 'index.html', 24 * 1048576));
    assert.throws(() => checkFiles(big), /264.0 MB; the limit is 250 MB/);
    assert.equal(checkFiles([file('index.html', 10), file('a', 5)]), 15);
  });
});

describe('base-path hint', () => {
  it('finds root-absolute asset paths', () => {
    const html = '<script src="/assets/index-abc.js"></script><link href="/assets/a.css"><img src="./ok.png"><a href="https://x.org/">x</a><script src="//cdn.x/y.js"></script>';
    assert.deepEqual(absoluteAssetRefs(html, 'deck'), ['/assets/index-abc.js', '/assets/a.css']);
  });
  it('accepts relative paths and the item\'s own /<slug>/ base', () => {
    assert.deepEqual(absoluteAssetRefs('<script src="assets/a.js"></script><script src="/deck/a.js"></script><a href="/">home</a>', 'deck'), []);
  });
});
