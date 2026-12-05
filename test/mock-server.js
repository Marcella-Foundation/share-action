// A small local stand-in for the Marcella Share publish API, following the behaviour of
// marcella-internal packages/share/src/publish.js (PR #26): slugs bound to a repo id,
// content-addressed files (only unseen hashes are "missing"), sha256 + size checks on
// upload, finish refusing while files are missing, {error: {message, code}} errors.
// It also serves the GitHub OIDC token endpoint, minting fake tokens that carry claims.
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';

const ORG_ID = 296574181;
const AUDIENCE = 'https://share.marcellafoundation.org';
const SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$/;

export function fakeToken(claims) {
  return `fake.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
}

export async function startMock() {
  const state = {
    items: new Map(), // slug -> {repo, repo_id, title, current, visibility, versions: Map(n -> {files: Map(path -> {sha256,size}), state})}
    blobs: new Map(), // sha256 -> Buffer
    requests: [],
    failNext: [], // [{match: RegExp, status}] one-shot failures
    claims: null, // claims for the next tokens
  };

  const send = (res, status, body) => {
    res.writeHead(status, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(body));
  };
  const error = (res, status, message, extra = {}) => send(res, status, {error: {message, ...extra}});

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://mock');
    state.requests.push({method: req.method, path: url.pathname, bytes: body.length});

    // GitHub's OIDC token endpoint (ACTIONS_ID_TOKEN_REQUEST_URL).
    if (url.pathname === '/oidc') {
      if (req.headers.authorization !== 'Bearer request-token') return error(res, 401, 'bad request token');
      if (url.searchParams.get('audience') !== AUDIENCE) return error(res, 400, `wrong audience ${url.searchParams.get('audience')}`);
      return send(res, 200, {value: fakeToken(state.claims)});
    }

    const fail = state.failNext.findIndex(f => f.match.test(`${req.method} ${url.pathname}`));
    if (fail >= 0) {
      const [{status}] = state.failNext.splice(fail, 1);
      return error(res, status, 'injected failure');
    }

    const token = /^Bearer fake\.(.+)$/.exec(req.headers.authorization || '')?.[1];
    if (!token) return error(res, 401, 'The GitHub OIDC token is not valid for Marcella Share.');
    const claims = JSON.parse(Buffer.from(token, 'base64url').toString());
    if (claims.repository_owner_id !== ORG_ID) {
      return error(res, 403, `${claims.repository} is not in the Marcella-Foundation GitHub organization, so it can't publish to Marcella Share.`);
    }
    if (claims.ref !== 'refs/heads/main') return error(res, 403, `Publishing runs only from the main branch; this run is on ${claims.ref}.`);

    const rest = url.pathname.replace(/^\/_api\/publish\//, '');
    if (rest === 'start' && req.method === 'POST') {
      const m = JSON.parse(body.toString());
      if (!m.files?.some(f => f.path === 'index.html')) return error(res, 400, 'There is no index.html at the top of the published folder.');
      const slug = m.slug || claims.repository.split('/').pop().toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (!SLUG_RE.test(slug)) return error(res, 400, `\`${slug}\` can't be used as a slug.`);
      let item = state.items.get(slug);
      if (!item) {
        item = {repo: claims.repository, repo_id: claims.repository_id, title: m.title, type: m.type || 'deck', visibility: 'team', current: null, versions: new Map()};
        state.items.set(slug, item);
      }
      if (item.repo_id !== claims.repository_id) {
        return error(res, 409, `slug \`${slug}\` belongs to \`${item.repo}\`; set \`slug\` in share.json`, {code: 'slug_conflict'});
      }
      const n = item.versions.size + 1;
      const files = new Map(m.files.map(f => [f.path, {sha256: f.sha256, size: f.size}]));
      item.versions.set(n, {files, state: 'uploading', commit: m.commit_sha, manifest: m});
      const missing = [];
      const seen = new Set();
      for (const [path, f] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (state.blobs.has(f.sha256) || seen.has(f.sha256)) continue;
        seen.add(f.sha256);
        missing.push(path);
      }
      return send(res, 200, {slug, version: n, missing, url: `${AUDIENCE}/${slug}/`});
    }

    const m = /^([^/]+)\/(\d+)\/(.+)$/.exec(rest);
    if (!m) return error(res, 404, 'Unknown publish endpoint.');
    const [, slug, nText, rawPath] = m;
    const item = state.items.get(slug);
    const version = item?.versions.get(Number(nText));
    if (!version) return error(res, 404, `No version ${nText} of \`${slug}\`.`);
    if (item.repo_id !== claims.repository_id) return error(res, 403, `slug \`${slug}\` belongs to \`${item.repo}\``);
    if (version.state !== 'uploading') return error(res, 409, `Version ${nText} of \`${slug}\` is ${version.state}, not uploading.`);

    if (rawPath === 'finish' && req.method === 'POST') {
      const missing = [...version.files].filter(([, f]) => !state.blobs.has(f.sha256)).map(([p]) => p);
      if (missing.length) return error(res, 409, `Some files were not uploaded yet: ${missing.join(', ')}.`, {missing});
      for (const v of item.versions.values()) if (v.state === 'live') v.state = 'superseded';
      version.state = 'live';
      item.current = Number(nText);
      return send(res, 200, {slug, version: item.current, state: 'live', visibility: item.visibility, url: `${AUDIENCE}/${slug}/`});
    }
    if (req.method !== 'PUT') return error(res, 405, 'Use PUT.');
    const path = rawPath.split('/').map(decodeURIComponent).join('/');
    const f = version.files.get(path);
    if (!f) return error(res, 404, `${path} is not in the file list for version ${nText}.`);
    if (Number(req.headers['content-length']) !== f.size || body.length !== f.size) return error(res, 400, `${path} is ${body.length} bytes, but ${f.size} were declared.`);
    if (createHash('sha256').update(body).digest('hex') !== f.sha256) return error(res, 400, `${path} does not match its declared sha256.`);
    state.blobs.set(f.sha256, body);
    return send(res, 200, {path, stored: true});
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {state, base, close: () => new Promise(r => server.close(r))};
}
