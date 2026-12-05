// Collecting, hashing and checking the files to publish.
import {createHash} from 'node:crypto';
import {createReadStream, lstatSync, readdirSync, statSync} from 'node:fs';
import {join, relative, sep} from 'node:path';
import {ShareError} from './errors.js';

// The server's limits (marcella-internal packages/share/src/publish.js).
export const LIMITS = {files: 2000, fileBytes: 25 * 1024 * 1024, versionBytes: 250 * 1024 * 1024, pathLength: 512};

const mb = bytes => (bytes / 1048576).toFixed(1);

// Every file under root, as {full, path, size} with '/'-separated paths, sorted.
// Skips dotfiles and dot-folders, node_modules/ and the top-level share.json.
// Symlinked files are followed; symlinked folders are skipped (they can loop).
export function collectFiles(root, {onSkip} = {}) {
  const out = [];
  const walk = dir => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const full = join(dir, name);
      let st = lstatSync(full);
      if (st.isSymbolicLink()) {
        try {
          st = statSync(full);
        } catch {
          onSkip?.(full, 'broken link');
          continue;
        }
        if (st.isDirectory()) {
          onSkip?.(full, 'linked folder');
          continue;
        }
      }
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        const path = relative(root, full).split(sep).join('/');
        if (path === 'share.json') continue;
        out.push({full, path, size: st.size});
      }
    }
  };
  walk(root);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// Plain-language checks before anything is uploaded; the server checks the same things.
export function checkFiles(files, {outputLabel = 'the published folder'} = {}) {
  if (!files.some(f => f.path === 'index.html')) {
    throw new ShareError(`There is no index.html at the top of ${outputLabel}. Marcella Share opens index.html as the item's front page: add one, or set "output" in share.json to the folder that has it.`);
  }
  if (files.length > LIMITS.files) {
    throw new ShareError(`Too many files: ${files.length} (the limit is ${LIMITS.files}). Publish only the built site: set "output" in share.json to its folder.`);
  }
  let total = 0;
  for (const f of files) {
    if (f.path.length > LIMITS.pathLength) throw new ShareError(`This file path is too long (over ${LIMITS.pathLength} characters): ${f.path.slice(0, 80)}...`);
    if (f.size > LIMITS.fileBytes) {
      throw new ShareError(`${f.path} is ${mb(f.size)} MB; files can be at most 25 MB. Compress it, or host it elsewhere (a YouTube or Drive link) and link to it.`);
    }
    total += f.size;
  }
  if (total > LIMITS.versionBytes) {
    const biggest = [...files].sort((a, b) => b.size - a.size).slice(0, 3).map(f => `${f.path} (${mb(f.size)} MB)`).join(', ');
    throw new ShareError(`Everything together is ${mb(total)} MB; the limit is 250 MB. The biggest files are ${biggest}.`);
  }
  return total;
}

export function sha256File(full) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256');
    createReadStream(full).on('error', reject).on('data', c => hash.update(c)).on('end', () => resolvePromise(hash.digest('hex')));
  });
}

export async function hashFiles(files) {
  const out = [];
  for (const f of files) out.push({...f, sha256: await sha256File(f.full)});
  return out;
}

// Root-absolute asset references (src="/assets/x.js") break under /<slug>/. Returns a few
// of them, for a warning; protocol-relative (//cdn) and the item's own /<slug>/ are fine.
export function absoluteAssetRefs(html, slug) {
  const found = [];
  const re = /\b(?:src|href)\s*=\s*["'](\/(?!\/)[^"'#?]*)/gi;
  let m;
  while ((m = re.exec(String(html || ''))) && found.length < 3) {
    const ref = m[1];
    if (ref === '/' || ref.startsWith(`/${slug}/`)) continue;
    found.push(ref);
  }
  return found;
}
