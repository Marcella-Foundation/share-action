// Marcella Share action: build, collect, publish, summarise.
import * as core from '@actions/core';
import * as exec from '@actions/exec';
import {existsSync, readFileSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {buildEnv, detectBuild, pickOutput} from './build.js';
import {readShareJson, resolveSlug, resolveTitle} from './config.js';
import {MISSING_ID_TOKEN, ShareError} from './errors.js';
import {absoluteAssetRefs, checkFiles, collectFiles, hashFiles} from './files.js';
import {AUDIENCE, createClient, publish} from './publish.js';

export const ORG_ID = '296574181';
export const ORG_NAME = 'Marcella-Foundation';
export const PORTAL_URL = 'https://internal.marcellafoundation.org/';

const VISIBILITY = {
  team: 'Team only. Change it in the portal.',
  people: 'Team and invited people. Change it in the portal.',
  public: 'Public: anyone with the link. Change it in the portal.',
};

async function getToken() {
  if (!process.env.ACTIONS_ID_TOKEN_REQUEST_URL || !process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    throw new ShareError(MISSING_ID_TOKEN, {code: 'id_token'});
  }
  try {
    return await core.getIDToken(AUDIENCE);
  } catch (err) {
    throw new ShareError(`GitHub would not give this workflow a sign-in token: ${err.message}\n\n${MISSING_ID_TOKEN}`, {code: 'id_token'});
  }
}

// Stops early, before building, when the repo can't publish anyway.
function checkRepo(env) {
  const ownerId = env.GITHUB_REPOSITORY_OWNER_ID;
  if (ownerId && ownerId !== ORG_ID) {
    const repo = env.GITHUB_REPOSITORY || 'This repo';
    throw new ShareError(`${repo} is not in the ${ORG_NAME} GitHub organization, so it can't publish to Marcella Share. Transfer the repo to the organization (repo Settings → Transfer), then run this again.`, {code: 'outside_org'});
  }
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    throw new ShareError(MISSING_ID_TOKEN, {code: 'id_token'});
  }
}

async function writeSummary(result, fileCount, title) {
  const visibility = VISIBILITY[result.visibility] || `${result.visibility}. Change it in the portal.`;
  const lines = [
    `### Shared: [${title.replace(/[\\[\]*_`<>]/g, c => `\\${c}`)}](${result.url})`,
    '',
    `**Link:** ${result.url}`,
    '',
    `- **Version:** ${result.version}`,
    `- **Visibility:** ${visibility} ([portal](${PORTAL_URL}))`,
    `- **Files:** ${fileCount} (${result.uploaded} uploaded, the rest unchanged)`,
  ];
  if (result.state === 'superseded') lines.push('', '_A newer publish went live first, so the link shows that one; this version is kept in the history._');
  await core.summary.addRaw(lines.join('\n') + '\n').write();
}

export async function run(env = process.env) {
  try {
    const endpoint = core.getInput('endpoint') || AUDIENCE;
    const workspace = env.GITHUB_WORKSPACE || process.cwd();
    const dir = resolve(workspace, core.getInput('working-directory') || '.');
    if (!existsSync(dir)) throw new ShareError(`working-directory "${core.getInput('working-directory')}" does not exist in the repo.`);
    const repository = env.GITHUB_REPOSITORY || '';

    checkRepo(env);

    // 1. share.json
    const {config, warnings} = readShareJson(dir);
    for (const w of warnings) core.warning(w);
    const slug = resolveSlug(config, repository);

    // 2. build
    const plan = detectBuild(dir, config);
    core.info(`Build: ${plan.reason}.`);
    if (plan.commands.length) {
      const opts = {cwd: dir, env: buildEnv(slug, env)};
      for (const command of plan.commands) {
        await core.group(command, async () => {
          const code = await exec.exec('bash', ['-eo', 'pipefail', '-c', command], {...opts, ignoreReturnCode: true});
          if (code !== 0) throw new ShareError(`The build failed: "${command}" exited with code ${code}. The log above shows why. Nothing was published.`, {code: 'build'});
        });
      }
    }

    // 3-4. output folder and files
    const output = pickOutput(dir, config, plan.commands.length > 0);
    const outputLabel = relative(workspace, output) || 'the repo';
    core.info(`Publishing ${outputLabel === 'the repo' ? 'the repo root' : `${outputLabel}/`}.`);
    const collected = collectFiles(output, {onSkip: (p, why) => core.info(`Skipping ${relative(output, p)} (${why}).`)});
    const total = checkFiles(collected, {outputLabel: outputLabel === 'the repo' ? 'the repo' : `${outputLabel}/`});

    // 5. title
    const indexHtml = readFileSync(join(output, 'index.html'), 'utf8');
    const title = resolveTitle(config, indexHtml, repository);
    const absolute = absoluteAssetRefs(indexHtml, slug);
    if (absolute.length) {
      core.warning(`index.html loads ${absolute.map(r => `"${r}"`).join(', ')} from the site root, but this item lives under /${slug}/, so those files may not load. Use relative paths (for Vite: vite build --base=./). See "Base paths" in the share-action README.`);
    }

    // 6. publish
    const files = await hashFiles(collected);
    core.info(`${files.length} files, ${(total / 1048576).toFixed(1)} MB. Slug: ${slug}. Title: ${title}.`);
    const client = createClient({endpoint, getToken, log: m => core.info(m)});
    const result = await publish({client, slug, title, config, commitSha: env.GITHUB_SHA, files, log: m => core.info(m)});

    // 7. summary
    core.setOutput('url', result.url);
    core.setOutput('slug', result.slug);
    core.setOutput('version', String(result.version));
    core.info(`Live: ${result.url} (version ${result.version}, ${result.visibility}).`);
    await writeSummary(result, files.length, title);
    return result;
  } catch (err) {
    // 8. plain failures
    core.setFailed(err instanceof ShareError ? err.message : `Unexpected error: ${err?.stack || err}`);
    return null;
  }
}
