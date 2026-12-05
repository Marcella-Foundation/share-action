// The publish API client (contract: marcella-internal packages/share/src/publish.js).
//   POST /_api/publish/start                  -> {slug, version, missing: [paths], url}
//   PUT  /_api/publish/<slug>/<n>/<path>      raw bytes, sha256 checked by the server
//   POST /_api/publish/<slug>/<n>/finish      -> {slug, version, state, visibility, url}
// Errors come back as {error: {message, code?}}.
import {readFile} from 'node:fs/promises';
import {ShareError} from './errors.js';

export const AUDIENCE = 'https://share.marcellafoundation.org';
export const CONCURRENCY = 4;
const RETRY_DELAYS_MS = [1000, 3000, 9000];
const TOKEN_REUSE_MS = 4 * 60 * 1000;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');

// Turns a server refusal into a message for the person reading the log.
export function explain(status, data, what) {
  const message = data?.error?.message;
  const code = data?.error?.code;
  if (code === 'slug_conflict' || (status === 409 && /slug/.test(message || ''))) {
    return new ShareError(`${message || 'That slug is taken.'}\nPick another link name: add "slug" to share.json in the repo root, e.g. { "slug": "my-deck-2026" }.`, {status, code: 'slug_conflict'});
  }
  if (status === 403 && /organization/i.test(message || '')) {
    return new ShareError(`${message}\nOnly repos owned by the Marcella-Foundation GitHub organization can publish. Transfer the repo to the organization (repo Settings → Transfer), then run this again.`, {status, code: 'outside_org'});
  }
  if (status === 403 && /main branch/i.test(message || '')) {
    return new ShareError(`${message}\nPublishing happens from main only: merge your changes into main and the workflow will publish them.`, {status, code: 'branch'});
  }
  if (status === 401) {
    return new ShareError(`Marcella Share did not accept this workflow's GitHub sign-in token: ${message || 'no reason given'}`, {status, code: 'token'});
  }
  if (status >= 500) {
    return new ShareError(`Marcella Share had a problem while ${what} (HTTP ${status}${message ? `: ${message}` : ''}). Nothing changed on the live link. Re-run this job in a few minutes.`, {status, code: 'server'});
  }
  return new ShareError(message || `Marcella Share refused ${what} (HTTP ${status}).`, {status, code});
}

export function createClient({endpoint, getToken, fetchImpl = fetch, retryDelays = RETRY_DELAYS_MS, log = () => {}}) {
  const base = String(endpoint).replace(/\/+$/, '');
  let cached;
  async function token() {
    if (cached && Date.now() - cached.at < TOKEN_REUSE_MS) return cached.value;
    cached = {value: await getToken(), at: Date.now()};
    return cached.value;
  }

  // One request. Retries 5xx answers and network failures when `retry` is set.
  async function call(method, path, {body, headers = {}, what, retry = false}) {
    const attempts = retry ? retryDelays.length + 1 : 1;
    for (let i = 0; i < attempts; i++) {
      let res;
      try {
        res = await fetchImpl(base + path, {method, body, headers: {Authorization: `Bearer ${await token()}`, ...headers}});
      } catch (err) {
        if (i + 1 < attempts) {
          log(`Network error while ${what} (${err.message}); retrying.`);
          await sleep(retryDelays[i]);
          continue;
        }
        if (err instanceof ShareError) throw err;
        throw new ShareError(`Could not reach Marcella Share at ${base} while ${what}: ${err.cause?.message || err.message}. Re-run this job in a few minutes.`, {code: 'network'});
      }
      const text = await res.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = {};
      }
      if (res.ok) return data;
      if (res.status >= 500 && i + 1 < attempts) {
        log(`Marcella Share answered ${res.status} while ${what}; retrying.`);
        await sleep(retryDelays[i]);
        continue;
      }
      throw explain(res.status, data, what);
    }
    throw new ShareError(`Giving up on ${what}.`);
  }

  return {
    start(manifest) {
      return call('POST', '/_api/publish/start', {
        body: JSON.stringify(manifest),
        headers: {'Content-Type': 'application/json'},
        what: 'starting the publish',
      });
    },
    async upload(slug, version, file) {
      const bytes = await readFile(file.full);
      return call('PUT', `/_api/publish/${slug}/${version}/${encodePath(file.path)}`, {
        body: bytes,
        headers: {'Content-Type': 'application/octet-stream'},
        what: `uploading ${file.path}`,
        retry: true,
      });
    },
    finish(slug, version) {
      return call('POST', `/_api/publish/${slug}/${version}/finish`, {what: 'finishing the publish'});
    },
  };
}

// Runs fn over items, at most `limit` at a time. The first failure stops new work and is thrown.
export async function eachLimit(items, limit, fn) {
  const queue = [...items];
  let failed = null;
  const worker = async () => {
    while (queue.length && !failed) {
      const item = queue.shift();
      try {
        await fn(item);
      } catch (err) {
        failed ||= err;
      }
    }
  };
  await Promise.all(Array.from({length: Math.min(limit, queue.length)}, worker));
  if (failed) throw failed;
}

// start -> upload the files the server is missing -> finish.
export async function publish({client, slug, title, config, commitSha, files, log = () => {}}) {
  const started = await client.start({
    slug,
    title,
    type: config.type,
    category: config.category,
    description: config.description,
    spa: config.spa === true,
    commit_sha: commitSha,
    files: files.map(({path, size, sha256}) => ({path, size, sha256})),
  });
  const version = started.version;
  const realSlug = started.slug || slug;
  const missing = Array.isArray(started.missing) ? started.missing : [];
  const byPath = new Map(files.map(f => [f.path, f]));
  log(`Version ${version} of ${realSlug}: uploading ${missing.length} of ${files.length} files (the rest are unchanged).`);

  let done = 0;
  await eachLimit(missing, CONCURRENCY, async path => {
    const file = byPath.get(path);
    if (!file) throw new ShareError(`Marcella Share asked for ${path}, which is not in this publish. Re-run the job.`);
    await client.upload(realSlug, version, file);
    done += 1;
    if (done % 25 === 0 || done === missing.length) log(`  uploaded ${done}/${missing.length}`);
  });

  const finished = await client.finish(realSlug, version);
  return {
    slug: finished.slug || realSlug,
    version: finished.version ?? version,
    url: finished.url || started.url,
    visibility: finished.visibility || 'team',
    state: finished.state,
    uploaded: missing.length,
  };
}
