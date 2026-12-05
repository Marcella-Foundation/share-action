import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {defaultSlug, isValidSlug, readShareJson, resolveSlug, resolveTitle, titleFromHtml} from '../src/config.js';
import {makeTree} from './helpers.js';

describe('slug defaults', () => {
  it('lowercases the repo name and turns _ into -', () => {
    assert.equal(defaultSlug('Marcella-Foundation/LTCC_Presentation'), 'ltcc-presentation');
    assert.equal(defaultSlug('fall-cohort-session-1'), 'fall-cohort-session-1');
  });
  it('turns other characters into single dashes and trims them, like the server', () => {
    assert.equal(defaultSlug('Org/My.Cool  Deck!'), 'my-cool-deck');
    assert.equal(defaultSlug('Org/__Hidden__'), 'hidden');
    assert.equal(defaultSlug('Org/' + 'a'.repeat(49) + '_b'), 'a'.repeat(49));
  });
  it('uses share.json slug when set', () => {
    assert.equal(resolveSlug({slug: 'ltcc-2026'}, 'Marcella-Foundation/LTCC_Presentation'), 'ltcc-2026');
    assert.equal(resolveSlug({}, 'Marcella-Foundation/LTCC_Presentation'), 'ltcc-presentation');
  });
  it('refuses bad and reserved slugs with a plain message', () => {
    assert.throws(() => resolveSlug({slug: 'Bad Slug'}, 'x/y'), /can't be used as the link name.*Change "slug" in share.json/);
    assert.throws(() => resolveSlug({}, 'x/admin'), /reserved word.*Set "slug"/);
    assert.throws(() => resolveSlug({}, 'x/___'), /Could not work out a slug/);
    assert.equal(isValidSlug('a'), true);
    assert.equal(isValidSlug('-a'), false);
    assert.equal(isValidSlug('a'.repeat(51)), false);
  });
});

describe('title defaults', () => {
  it('reads <title> from index.html', () => {
    assert.equal(titleFromHtml('<html><head><title>\n  LTCC &amp; Atrium &#8212; 2026 </title></head>'), 'LTCC & Atrium — 2026');
    assert.equal(titleFromHtml('<TITLE lang="en">Deck</TITLE>'), 'Deck');
    assert.equal(titleFromHtml('<title></title>'), null);
    assert.equal(titleFromHtml('<h1>no title</h1>'), null);
  });
  it('prefers share.json, then <title>, then the repo name', () => {
    assert.equal(resolveTitle({title: 'From JSON'}, '<title>From HTML</title>', 'o/Repo'), 'From JSON');
    assert.equal(resolveTitle({}, '<title>From HTML</title>', 'o/Repo'), 'From HTML');
    assert.equal(resolveTitle({}, '<p>none</p>', 'o/LTCC_Presentation'), 'LTCC_Presentation');
  });
});

describe('share.json', () => {
  it('is optional', () => {
    assert.deepEqual(readShareJson(makeTree({})), {config: {}, warnings: []});
  });
  it('reads every field', () => {
    const cfg = {slug: 'ltcc-2026', title: 'LTCC', type: 'deck', category: 'lead', description: 'd', build: 'npm run build', output: 'dist', spa: false};
    assert.deepEqual(readShareJson(makeTree({'share.json': JSON.stringify(cfg)})).config, cfg);
  });
  it('ignores visibility with a warning', () => {
    const {warnings} = readShareJson(makeTree({'share.json': '{"visibility":"public"}'}));
    assert.match(warnings[0], /visibility.*only in the portal/);
  });
  it('explains bad JSON and bad values', () => {
    assert.throws(() => readShareJson(makeTree({'share.json': '{nope'})), /share.json is not valid JSON/);
    assert.throws(() => readShareJson(makeTree({'share.json': '{"type":"slides"}'})), /"type" must be one of deck, tool/);
    assert.throws(() => readShareJson(makeTree({'share.json': '{"category":"x"}'})), /"category" must be one of/);
    assert.throws(() => readShareJson(makeTree({'share.json': '{"spa":"yes"}'})), /"spa" must be true or false/);
    assert.throws(() => readShareJson(makeTree({'share.json': '[]'})), /must be a JSON object/);
  });
});
