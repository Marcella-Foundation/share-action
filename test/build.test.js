import assert from 'node:assert/strict';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {buildEnv, detectBuild, pickOutput} from '../src/build.js';
import {makeTree} from './helpers.js';

const pkg = scripts => JSON.stringify({name: 'x', scripts});

describe('build detection', () => {
  it('runs share.json "build" when set, even with a package.json', () => {
    const dir = makeTree({'package.json': pkg({build: 'vite build'})});
    assert.deepEqual(detectBuild(dir, {build: 'make site'}).commands, ['make site']);
  });
  it('runs npm ci && npm run build when package.json has a build script and a lockfile', () => {
    const dir = makeTree({'package.json': pkg({build: 'vite build'}), 'package-lock.json': '{}'});
    assert.deepEqual(detectBuild(dir, {}), {kind: 'npm', commands: ['npm ci', 'npm run build'], reason: 'package.json has a "build" script'});
  });
  it('falls back to npm install without a lockfile', () => {
    const dir = makeTree({'package.json': pkg({build: 'vite build'})});
    assert.deepEqual(detectBuild(dir, {}).commands, ['npm install', 'npm run build']);
  });
  it('publishes static files when there is no build script', () => {
    assert.equal(detectBuild(makeTree({'index.html': 'x'}), {}).kind, 'none');
    assert.equal(detectBuild(makeTree({'package.json': pkg({test: 'x'})}), {}).kind, 'none');
  });
  it('lets share.json turn the build off', () => {
    assert.equal(detectBuild(makeTree({'package.json': pkg({build: 'x'})}), {build: false}).kind, 'none');
  });
  it('sets SHARE_BASE and BASE_URL to /<slug>/', () => {
    const env = buildEnv('ltcc-presentation', {PATH: '/bin'});
    assert.equal(env.SHARE_BASE, '/ltcc-presentation/');
    assert.equal(env.BASE_URL, '/ltcc-presentation/');
    assert.equal(env.PATH, '/bin');
  });
});

describe('output folder', () => {
  it('uses share.json "output"', () => {
    const dir = makeTree({'site/index.html': 'x', 'dist/index.html': 'x'});
    assert.equal(pickOutput(dir, {output: 'site'}, true), join(dir, 'site'));
  });
  it('after a build, picks the first of dist, build, out, _site', () => {
    const first = makeTree({'dist/a': 'x', 'build/a': 'x'});
    assert.equal(pickOutput(first, {}, true), join(first, 'dist'));
    const dir = makeTree({'out/a': 'x', 'build/a': 'x', '_site/a': 'x'});
    assert.equal(pickOutput(dir, {}, true), join(dir, 'build'));
    const site = makeTree({'_site/a': 'x'});
    assert.equal(pickOutput(site, {}, true), join(site, '_site'));
  });
  it('uses the root without a build, or when the build made none of those', () => {
    const dir = makeTree({'dist/index.html': 'x', 'index.html': 'x'});
    assert.equal(pickOutput(dir, {}, false), dir);
    const plain = makeTree({'index.html': 'x'});
    assert.equal(pickOutput(plain, {}, true), plain);
  });
  it('explains a missing or outside output folder', () => {
    const dir = makeTree({'index.html': 'x'});
    assert.throws(() => pickOutput(dir, {output: 'dist'}, true), /build finished, but the output folder "dist"/);
    assert.throws(() => pickOutput(dir, {output: 'dist'}, false), /doesn't exist/);
    assert.throws(() => pickOutput(dir, {output: '../elsewhere'}, false), /outside the repo/);
  });
});
