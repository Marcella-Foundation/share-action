// Build detection (SPEC "The action", steps 2-3).
import {existsSync, readFileSync, statSync} from 'node:fs';
import {join, relative, resolve, sep} from 'node:path';
import {ShareError} from './errors.js';

export const OUTPUT_CANDIDATES = ['dist', 'build', 'out', '_site'];

// Decides what to run. Returns {kind, commands, reason}:
//   kind 'custom' - share.json "build" is set
//   kind 'npm'    - package.json has a "build" script: npm ci (or npm install) then npm run build
//   kind 'none'   - publish the files as they are
export function detectBuild(dir, config = {}) {
  if (config.build === false) return {kind: 'none', commands: [], reason: 'share.json sets "build": false'};
  if (typeof config.build === 'string' && config.build.trim()) {
    return {kind: 'custom', commands: [config.build.trim()], reason: 'share.json "build"'};
  }
  const pkgFile = join(dir, 'package.json');
  if (existsSync(pkgFile)) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
    } catch (err) {
      throw new ShareError(`package.json is not valid JSON (${err.message}).`);
    }
    if (typeof pkg?.scripts?.build === 'string' && pkg.scripts.build.trim()) {
      const install = existsSync(join(dir, 'package-lock.json')) || existsSync(join(dir, 'npm-shrinkwrap.json')) ? 'npm ci' : 'npm install';
      return {kind: 'npm', commands: [install, 'npm run build'], reason: 'package.json has a "build" script'};
    }
  }
  return {kind: 'none', commands: [], reason: 'no build step found; publishing the files as they are'};
}

// Environment for the build: the item's path, for tools that need an absolute base.
export function buildEnv(slug, base = process.env) {
  return {...base, SHARE_BASE: `/${slug}/`, BASE_URL: `/${slug}/`, SHARE_SLUG: slug};
}

const isDir = p => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// The folder to publish: share.json "output", else the first of dist/, build/, out/, _site/
// after a build, else the working directory itself.
export function pickOutput(dir, config = {}, built = false) {
  const root = resolve(dir);
  if (config.output) {
    const out = resolve(root, config.output);
    const rel = relative(root, out);
    if (rel === '..' || rel.startsWith(`..${sep}`)) {
      throw new ShareError(`share.json "output" (${config.output}) points outside the repo. Use a folder inside it, like "dist".`);
    }
    if (!isDir(out)) {
      throw new ShareError(built
        ? `The build finished, but the output folder "${config.output}" from share.json doesn't exist. Check "output" matches where your build writes its files.`
        : `The output folder "${config.output}" from share.json doesn't exist. Commit that folder, or set "build" in share.json so it gets built.`);
    }
    return out;
  }
  if (built) {
    for (const name of OUTPUT_CANDIDATES) {
      if (isDir(join(root, name))) return join(root, name);
    }
  }
  return root;
}
