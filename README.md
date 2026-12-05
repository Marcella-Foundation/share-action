# Marcella Share action

Publishes a repo's web deck or small web tool to **Marcella Share**, at a link that never changes:

```
https://share.marcellafoundation.org/<slug>/
```

Every push to `main` publishes a new version to the same link. New items are visible to the
**team only** (anyone signed in with an `@marcellafoundation.org` account). Sharing with
outside people, or making something public, is done in the portal
(<https://internal.marcellafoundation.org/>), never from the repo.

It works for any repo in the **Marcella-Foundation** GitHub organization. No secrets, tokens
or setup: the workflow proves which repo it comes from with GitHub's own sign-in (OIDC).

## Quick start (2 minutes)

1. The repo must be in the Marcella-Foundation organization and have an `index.html`
   (or a build that makes one).
2. Add this file as `.github/workflows/share.yml` ([also in examples/](examples/share.yml)):

   ```yaml
   name: Share
   on: { push: { branches: [main] }, workflow_dispatch: {} }
   permissions: { id-token: write, contents: read }
   jobs:
     share:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: Marcella-Foundation/share-action@v1
   ```

3. Commit and push to `main`.
4. Open the repo's **Actions** tab → the **Share** run. Its summary shows the link, the version
   and who can see it:

   > **Link:** https://share.marcellafoundation.org/ltcc-presentation/
   > - Version: 1
   > - Visibility: Team only. Change it in the portal.
   > - Files: 42

That's it. Push again and the same link shows the new version. To publish without a new
commit, use **Actions → Share → Run workflow**.

## What it does

1. Reads `share.json` from the repo root, if there is one.
2. Builds the site:
   - if `share.json` has `"build"`, runs that command;
   - otherwise, if `package.json` has a `build` script, runs `npm ci && npm run build`
     (`npm install` when there is no `package-lock.json`);
   - otherwise publishes the files as they are.
3. Picks the folder to publish: `"output"` from `share.json`; else, after a build, the first of
   `dist/`, `build/`, `out/`, `_site/`; else the repo root.
4. Collects every file in it, except dotfiles and dot-folders (`.git`, `.github`, `.env`, …),
   `node_modules/` and `share.json`.
5. Uploads only the files that changed since the last version (4 at a time, retrying server
   errors), then switches the link to the new version in one step. Until then, the old version
   keeps showing.

The default **slug** is the repo name in lowercase, with `_` and other characters turned into
`-`: `LTCC_Presentation` becomes `ltcc-presentation`. The default **title** is the `<title>`
of `index.html`, then the repo name.

## share.json

Optional, in the repo root (or in `working-directory`). Every field is optional.

```json
{
  "slug": "ltcc-2026",
  "title": "LTCC Presentation",
  "type": "deck",
  "category": "lead",
  "description": "Lake Tahoe Community College presentation, Dec 2026",
  "build": "npm run build",
  "output": "dist",
  "spa": false
}
```

| Field | What it does | Default |
|---|---|---|
| `slug` | The link name: `share.marcellafoundation.org/<slug>/`. 1–50 lowercase letters, digits and dashes. The first repo to publish a slug owns it. | repo name, lowercased, `_` → `-` |
| `title` | The name shown in the portal. | `<title>` of `index.html`, then the repo name |
| `type` | `deck`, `tool`, `doc`, `app` or `other`. | `deck` |
| `category` | `feed`, `read`, `lead`, `atrium` or `other`. | none |
| `description` | One line for the portal. | none |
| `build` | Command that builds the site (runs in bash). `false` skips building even if `package.json` has a build script. | see "What it does" |
| `output` | Folder to publish, relative to the repo root. | `dist/`, `build/`, `out/` or `_site/` after a build, else the root |
| `spa` | `true` for single-page apps: unknown paths show `index.html` instead of a 404. | `false` |

There is deliberately **no `visibility` field**: a push can never make something public. If one
is there, it is ignored with a warning.

`title`, `type`, `category` and `description` are used when an item is **first** published.
After that the portal owns them, so edit them there. `spa` is applied on every publish.

### Action inputs

| Input | What it does |
|---|---|
| `working-directory` | Folder holding `share.json` and the site, when it isn't the repo root (e.g. a monorepo). Default `.` |
| `endpoint` | For testing this action only. Leave it unset. |

Outputs: `url`, `slug`, `version`, for later steps.

## Base paths

The item lives under `/<slug>/`, not at the root of a website. Pages that load files with
**relative** paths (`assets/app.js`, `./img/a.png`) work as they are. Paths that start with `/`
(`/assets/app.js`) look at the top of `share.marcellafoundation.org` and break. The action warns
when `index.html` has any.

- **Vite:** build with `vite build --base=./`, or set `base: './'` in `vite.config.js`.
  The easy way: in `package.json`, `"build": "vite build --base=./"`.
- **Decks that already work on GitHub Pages** (served under `/<repo>/`) already use relative
  paths, so they work here too.
- **Other tools** that need an absolute base can use the environment variables the action sets
  during the build: `SHARE_BASE` and `BASE_URL`, both `/<slug>/` (e.g. `/ltcc-presentation/`).
  Examples: Astro `astro build --base "$SHARE_BASE"`, Next.js static export with
  `basePath: process.env.SHARE_BASE?.replace(/\/$/, '')`, create-react-app `"homepage": "."`.
- Links between pages should be relative too (`about.html`, not `/about.html`).

## Who can see it (visibility)

| Level | Who | Set where |
|---|---|---|
| **Team** (default) | Anyone signed in with an `@marcellafoundation.org` account | automatic on first publish |
| **People** | The team plus named outside emails (they sign in with an emailed code) | the portal |
| **Public** | Anyone with the link, signed in or not | the portal (asks you to confirm) |

Change it in the portal, <https://internal.marcellafoundation.org/>, on the item's page. **Never
from the repo**: nothing in the workflow or `share.json` can change who sees an item, and
publishing a new version keeps whatever visibility the item already has.

Links are never indexed by search engines, public ones included.

## Limits

- 2,000 files, 25 MB per file, 250 MB per version.
- An `index.html` at the top of the published folder.
- Runs from `main` (or `master`) only.
- The last 5 versions are kept.

## Troubleshooting

The job's red error line says what went wrong in plain words. The common ones:

| Message says | Fix |
|---|---|
| **"not allowed to ask GitHub for a sign-in token"** | The workflow lacks `id-token: write`. Add this line at the top level of `.github/workflows/share.yml` (next to `on:`): `permissions: { id-token: write, contents: read }` |
| **"slug `x` belongs to `Marcella-Foundation/other-repo`"** | Another repo already published that link. Pick another: add `"slug": "x-2026"` to `share.json`. |
| **"not in the Marcella-Foundation GitHub organization"** | Only org repos can publish. Transfer the repo to the org (repo Settings → Transfer), then run again. |
| **"There is no index.html at the top of …"** | The published folder needs an `index.html`. Rename your main page, or set `"output"` to the folder that has it. |
| **"… is 30.0 MB; files can be at most 25 MB"** or **"the limit is 250 MB"** | Compress big videos/images, or host them elsewhere (YouTube, Drive) and link to them. If the whole repo is being published by mistake, set `"output"`. |
| **"Too many files"** | You're probably publishing the source, not the build. Set `"output"` to the build folder. |
| **"The build failed"** | Read the log above it; it's your project's own build error. Try `npm run build` locally. |
| **"output folder … doesn't exist"** | `"output"` doesn't match where the build writes. Check the build's output folder. |
| **"Publishing runs only from the main branch"** | Merge into `main`; the workflow publishes from there. |
| **"Marcella Share had a problem … (HTTP 5xx)"** | A server hiccup. Nothing changed on the live link. Re-run the job in a few minutes. |
| The page loads but is **blank or unstyled** | Base-path problem: see [Base paths](#base-paths). Check the browser console for 404s on `/assets/…`. |
| The link asks me to **sign in** | Expected: items are team only. Sign in with your `@marcellafoundation.org` Google account. To share outside the team, use the portal. |

## For Claude sessions

When someone asks you to "share this", "publish this deck" or "put this on Marcella Share",
follow this flow. **Confirm every time**; never add the workflow without an explicit yes.

1. **Check** the repo is in the `Marcella-Foundation` org (`gh repo view --json owner`) and has
   an `index.html` or a build that makes one. If it's outside the org, say so and stop; don't
   transfer repos yourself.
2. **Work out** what would be published, using the rules above:
   - slug (from `share.json`, else the repo name lowercased with `_` → `-`), and check the link
     isn't obviously someone else's;
   - title (`share.json`, else `<title>` of `index.html`, else the repo name);
   - type and category (ask if unclear; `deck` is the default);
   - build command and output folder (or "no build, publishing the repo root");
   - any root-absolute asset paths that would break under `/<slug>/` (suggest the fix).
3. **Show it and wait for a yes:**

   > I'll publish **Marcella-Foundation/LTCC_Presentation** to Marcella Share:
   > - Link: https://share.marcellafoundation.org/ltcc-presentation/
   > - Title: LTCC Presentation
   > - Type: deck · Category: lead
   > - Build: none, publishing the repo root
   > - Visibility: **Team** (anyone with a Marcella Foundation account). You can share it
   >   wider later in the portal.
   >
   > OK to go ahead?

   If they want a different slug, title, type, category, build or output, put it in
   `share.json`. If they ask for it to be **public or shared with someone**, explain that this
   happens in the portal after publishing (<https://internal.marcellafoundation.org/>); you
   can't do it from the repo.
4. **On yes:** add `.github/workflows/share.yml` exactly as in the quick start (plus
   `share.json` if needed), commit on `main` and push. If the repo works through pull
   requests, open one and say the link goes live when it is merged.
5. **Report the link:** watch the run (`gh run watch` / `gh run view --log-failed`) and give
   them the link from the job summary and the version. If it failed, explain the error in plain
   words using the troubleshooting table and offer the fix (and ask again before pushing it).

## Developing this action

```sh
npm ci
npm test          # unit tests + an end-to-end run of dist/ against a local mock of the publish API
npm run build     # bundles src/ into dist/ with ncc
```

Actions run straight from the repo with no install step, so **`dist/` is committed**. Rebuild and
commit it with every change to `src/`; CI fails when it's out of date.

The publish API contract lives in `marcella-internal` (`packages/share/src/publish.js`); the mock
in `test/mock-server.js` follows it. Releases are tagged `v1.x.y`, with `v1` moved to the latest.
