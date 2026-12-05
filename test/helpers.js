import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

// Makes a temp folder with the given files ({'a/b.txt': 'text'}).
export function makeTree(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'share-action-'));
  writeTree(root, files);
  return root;
}

export function writeTree(root, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), {recursive: true});
    writeFileSync(full, content);
  }
}
