import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {createClient, eachLimit, explain, publish} from '../src/publish.js';
import {makeTree} from './helpers.js';

const response = (status, body) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});

describe('publish client', () => {
  it('uploads at most 4 at a time', async () => {
    let active = 0, peak = 0;
    await eachLimit(Array.from({length: 20}, (_, i) => i), 4, async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 5));
      active--;
    });
    assert.equal(peak, 4);
  });

  it('retries an upload after a 5xx, but not a 4xx', async () => {
    const root = makeTree({'a.txt': 'a'});
    let calls = 0;
    const logs = [];
    const client = createClient({
      endpoint: 'http://x/', getToken: async () => 't', retryDelays: [0, 0, 0], log: m => logs.push(m),
      fetchImpl: async (url, init) => {
        calls++;
        assert.equal(url, 'http://x/_api/publish/deck/3/a.txt');
        assert.equal(init.headers.Authorization, 'Bearer t');
        return calls < 3 ? response(503, {}) : response(200, {stored: true});
      },
    });
    await client.upload('deck', 3, {path: 'a.txt', full: `${root}/a.txt`});
    assert.equal(calls, 3);
    assert.equal(logs.length, 2);

    let bad = 0;
    const strict = createClient({endpoint: 'http://x', getToken: async () => 't', retryDelays: [0], fetchImpl: async () => (bad++, response(400, {error: {message: 'a.txt does not match its declared sha256.'}}))});
    await assert.rejects(strict.upload('deck', 3, {path: 'a.txt', full: `${root}/a.txt`}), /does not match/);
    assert.equal(bad, 1);
  });

  it('gives up after the retries with a plain message', async () => {
    const root = makeTree({'a.txt': 'a'});
    const client = createClient({endpoint: 'http://x', getToken: async () => 't', retryDelays: [0, 0], fetchImpl: async () => response(502, {})});
    await assert.rejects(client.upload('d', 1, {path: 'a.txt', full: `${root}/a.txt`}), /had a problem while uploading a.txt \(HTTP 502\).*Re-run/);
  });

  it('percent-encodes each path segment', async () => {
    const root = makeTree({'my file#1.txt': 'a'});
    let seen;
    const client = createClient({endpoint: 'http://x', getToken: async () => 't', fetchImpl: async url => ((seen = url), response(200, {}))});
    await client.upload('d', 1, {path: 'dir/my file#1.txt', full: `${root}/my file#1.txt`});
    assert.equal(seen, 'http://x/_api/publish/d/1/dir/my%20file%231.txt');
  });

  it('only uploads what start reports missing, then finishes', async () => {
    const uploaded = [];
    const client = {
      start: async m => {
        assert.deepEqual(m.files.map(f => f.path), ['a', 'b', 'index.html']);
        assert.equal(m.spa, false);
        return {slug: 'd', version: 2, missing: ['b'], url: 'u'};
      },
      upload: async (slug, n, f) => uploaded.push(`${slug}/${n}/${f.path}`),
      finish: async (slug, n) => ({slug, version: n, state: 'live', visibility: 'team', url: 'https://share/d/'}),
    };
    const files = ['a', 'b', 'index.html'].map(path => ({path, size: 1, sha256: 'x'.repeat(64), full: path}));
    const result = await publish({client, slug: 'd', title: 'T', config: {}, commitSha: 'abc', files});
    assert.deepEqual(uploaded, ['d/2/b']);
    assert.deepEqual(result, {slug: 'd', version: 2, url: 'https://share/d/', visibility: 'team', state: 'live', uploaded: 1});
  });

  it('explains refusals in plain words', () => {
    assert.match(explain(409, {error: {message: 'slug `ltcc` belongs to `Marcella-Foundation/Other`; set `slug` in share.json', code: 'slug_conflict'}}, 'x').message,
      /belongs to `Marcella-Foundation\/Other`.*\nPick another link name: add "slug" to share.json/);
    assert.match(explain(403, {error: {message: 'me/repo is not in the Marcella-Foundation GitHub organization, so it can\'t publish to Marcella Share.'}}, 'x').message, /Transfer the repo/);
    assert.match(explain(403, {error: {message: 'Publishing runs only from the main branch; this run is on refs/heads/dev.'}}, 'x').message, /merge your changes into main/);
    assert.equal(explain(400, {error: {message: 'There is no index.html at the top of the published folder.'}}, 'x').message, 'There is no index.html at the top of the published folder.');
  });
});
