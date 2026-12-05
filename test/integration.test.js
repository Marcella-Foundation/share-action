// Runs the bundled action (dist/index.js, exactly what GitHub runs) against a local mock
// of the publish API, with the environment GitHub Actions provides.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {makeTree, writeTree} from './helpers.js';
import {startMock} from './mock-server.js';

const ACTION = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const LTCC = {repository: 'Marcella-Foundation/LTCC_Presentation', repository_id: 1001, repository_owner_id: 296574181, ref: 'refs/heads/main'};
const OTHER = {repository: 'Marcella-Foundation/ltcc-presentation-copy', repository_id: 2002, repository_owner_id: 296574181, ref: 'refs/heads/main'};
let mock;

before(async () => {
  mock = await startMock();
});
after(() => mock.close());

// Runs the action in `workspace` as `claims`' repo. Returns {code, log, summary, outputs}.
function runAction(workspace, claims, {inputs = {}, env = {}} = {}) {
  mock.state.claims = claims;
  const summary = join(workspace, '..', `summary-${process.hrtime.bigint()}.md`);
  const outputs = join(workspace, '..', `outputs-${process.hrtime.bigint()}.txt`);
  writeFileSync(summary, '');
  writeFileSync(outputs, '');
  const inputEnv = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v]));
  const childEnv = {
    PATH: process.env.PATH, HOME: process.env.HOME,
    GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: workspace, GITHUB_REPOSITORY: claims.repository,
    GITHUB_REPOSITORY_OWNER_ID: String(claims.repository_owner_id), GITHUB_SHA: 'abc123',
    GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: outputs,
    ACTIONS_ID_TOKEN_REQUEST_URL: `${mock.base}/oidc?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
    INPUT_ENDPOINT: mock.base, 'INPUT_WORKING-DIRECTORY': '.',
    npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
    ...inputEnv, ...env,
  };
  for (const [k, v] of Object.entries(childEnv)) if (v === undefined) delete childEnv[k];
  return new Promise(resolve => {
    const child = spawn(process.execPath, [ACTION], {cwd: workspace, env: childEnv});
    let log = '';
    child.stdout.on('data', d => (log += d));
    child.stderr.on('data', d => (log += d));
    child.on('close', code => {
      const parsed = {};
      const raw = readFileSync(outputs, 'utf8');
      for (const m of raw.matchAll(/^(\w+)<<(\S+)\n([\s\S]*?)\n\2$/gm)) parsed[m[1]] = m[3];
      resolve({code, log, summary: readFileSync(summary, 'utf8'), outputs: parsed});
    });
  });
}

const uploads = since => mock.state.requests.slice(since).filter(r => r.method === 'PUT').map(r => decodeURIComponent(r.path.split('/').slice(5).join('/')));

describe('share-action end to end (mock publish API)', () => {
  const deck = makeTree({
    'index.html': '<!doctype html><title>LTCC Presentation</title><script src="js/deck.js"></script>',
    'js/deck.js': 'console.log(1)',
    'img/a.png': 'png-a',
    'img/b.png': 'png-a', // same bytes as a.png: uploaded once
    'README.md': '# readme',
    '.github/workflows/share.yml': 'name: Share',
    'node_modules/x/index.js': 'x',
  });

  it('publishes a static deck: title from <title>, slug from the repo name, team only', async () => {
    const since = mock.state.requests.length;
    const r = await runAction(deck, LTCC);
    assert.equal(r.code, 0, r.log);
    assert.deepEqual(uploads(since).sort(), ['README.md', 'img/a.png', 'index.html', 'js/deck.js']);
    const item = mock.state.items.get('ltcc-presentation');
    assert.equal(item.title, 'LTCC Presentation');
    assert.equal(item.versions.get(1).commit, 'abc123');
    assert.deepEqual([...item.versions.get(1).files.keys()].sort(), ['README.md', 'img/a.png', 'img/b.png', 'index.html', 'js/deck.js']);
    assert.equal(r.outputs.url, 'https://share.marcellafoundation.org/ltcc-presentation/');
    assert.equal(r.outputs.version, '1');
    assert.match(r.summary, /\*\*Link:\*\* https:\/\/share\.marcellafoundation\.org\/ltcc-presentation\//);
    assert.match(r.summary, /\*\*Version:\*\* 1/);
    assert.match(r.summary, /Team only\. Change it in the portal\./);
    assert.match(r.summary, /\*\*Files:\*\* 5 \(4 uploaded/);
  });

  it('a second push updates the same link and uploads only what changed', async () => {
    writeTree(deck, {'js/deck.js': 'console.log(2)'});
    const since = mock.state.requests.length;
    const r = await runAction(deck, LTCC);
    assert.equal(r.code, 0, r.log);
    assert.deepEqual(uploads(since), ['js/deck.js']);
    assert.equal(r.outputs.url, 'https://share.marcellafoundation.org/ltcc-presentation/');
    assert.match(r.summary, /\*\*Version:\*\* 2/);
    assert.equal(mock.state.items.get('ltcc-presentation').current, 2);
  });

  it('retries an upload that gets a 5xx', async () => {
    writeTree(deck, {'js/deck.js': 'console.log(3)'});
    mock.state.failNext.push({match: /^PUT .*js\/deck\.js$/, status: 503});
    const since = mock.state.requests.length;
    const r = await runAction(deck, LTCC);
    assert.equal(r.code, 0, r.log);
    assert.deepEqual(uploads(since), ['js/deck.js', 'js/deck.js']);
    assert.match(r.log, /answered 503 while uploading js\/deck\.js; retrying/);
  });

  it('fails clearly on a slug conflict', async () => {
    const other = makeTree({'index.html': '<title>Copy</title>', 'share.json': '{"slug":"ltcc-presentation"}'});
    const r = await runAction(other, OTHER);
    assert.equal(r.code, 1);
    assert.match(r.log, /::error::slug `ltcc-presentation` belongs to `Marcella-Foundation\/LTCC_Presentation`/);
    assert.match(r.log, /Pick another link name: add "slug" to share.json/);
  });

  it('runs the npm build with SHARE_BASE, publishes dist/ and reads share.json', async () => {
    const app = makeTree({
      'package.json': JSON.stringify({name: 'tool', version: '1.0.0', scripts: {build: 'node build.mjs'}}),
      'package-lock.json': JSON.stringify({name: 'tool', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {'': {name: 'tool', version: '1.0.0'}}}),
      'build.mjs': "import {mkdirSync, writeFileSync} from 'node:fs'; mkdirSync('dist/assets', {recursive: true}); writeFileSync('dist/index.html', `<title>Built</title><script src=\"${process.env.SHARE_BASE}assets/app.js\"></script>`); writeFileSync('dist/assets/app.js', process.env.BASE_URL);",
      'index.html': '<title>Source</title>',
      'share.json': JSON.stringify({title: 'Selfie Tool', type: 'tool', category: 'atrium', spa: true}),
    });
    const since = mock.state.requests.length;
    const r = await runAction(app, OTHER);
    assert.equal(r.code, 0, r.log);
    assert.match(r.log, /npm ci/);
    assert.deepEqual(uploads(since).sort(), ['assets/app.js', 'index.html']);
    const item = mock.state.items.get('ltcc-presentation-copy');
    assert.equal(item.title, 'Selfie Tool');
    const manifest = item.versions.get(1).manifest;
    assert.equal(manifest.type, 'tool');
    assert.equal(manifest.category, 'atrium');
    assert.equal(manifest.spa, true);
    assert.equal(mock.state.blobs.get(manifest.files.find(f => f.path === 'assets/app.js').sha256).toString(), '/ltcc-presentation-copy/');
  });

  it('honours working-directory', async () => {
    const mono = makeTree({'site/index.html': '<title>Sub</title>', 'site/share.json': '{"slug":"sub-site"}', 'index.html': 'root'});
    const r = await runAction(mono, OTHER, {inputs: {'working-directory': 'site'}});
    assert.equal(r.code, 0, r.log);
    assert.equal(mock.state.items.get('sub-site').title, 'Sub');
  });

  it('stops a failed build before publishing', async () => {
    const broken = makeTree({'index.html': 'x', 'share.json': '{"slug":"broken","build":"echo nope && exit 3"}'});
    const r = await runAction(broken, OTHER);
    assert.equal(r.code, 1);
    assert.match(r.log, /The build failed: "echo nope && exit 3" exited with code 3/);
    assert.equal(mock.state.items.has('broken'), false);
  });

  it('fails clearly without index.html', async () => {
    const r = await runAction(makeTree({'slides.html': 'x', 'share.json': '{"slug":"no-index"}'}), OTHER);
    assert.equal(r.code, 1);
    assert.match(r.log, /There is no index.html at the top of the repo/);
  });

  it('fails clearly over the size limit', async () => {
    const big = makeTree({'index.html': 'x', 'share.json': '{"slug":"too-big"}'});
    writeFileSync(join(big, 'talk.mp4'), Buffer.alloc(26 * 1024 * 1024));
    const r = await runAction(big, OTHER);
    assert.equal(r.code, 1);
    assert.match(r.log, /talk.mp4 is 26.0 MB; files can be at most 25 MB/);
    rmSync(big, {recursive: true});
  });

  it('tells the person the exact permissions line when id-token: write is missing', async () => {
    const r = await runAction(makeTree({'index.html': 'x'}), OTHER, {env: {ACTIONS_ID_TOKEN_REQUEST_URL: undefined, ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined}});
    assert.equal(r.code, 1);
    assert.match(r.log, /permissions: \{ id-token: write, contents: read \}/);
  });

  it('refuses a repo outside the org before building', async () => {
    const outside = {...OTHER, repository: 'someone/deck', repository_owner_id: 42};
    const r = await runAction(makeTree({'index.html': 'x', 'share.json': '{"build":"touch built"}'}), outside);
    assert.equal(r.code, 1);
    assert.match(r.log, /someone\/deck is not in the Marcella-Foundation GitHub organization.*Transfer the repo/);
  });

  it('explains the server\'s outside-org refusal too', async () => {
    const outside = {...OTHER, repository: 'someone/deck', repository_owner_id: 42};
    const r = await runAction(makeTree({'index.html': 'x'}), outside, {env: {GITHUB_REPOSITORY_OWNER_ID: undefined}});
    assert.equal(r.code, 1);
    assert.match(r.log, /is not in the Marcella-Foundation GitHub organization, so it can't publish/);
    assert.match(r.log, /Transfer the repo/);
  });
});
