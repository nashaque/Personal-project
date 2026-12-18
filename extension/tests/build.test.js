import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, firefoxManifest } from '../scripts/build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

test('chrome manifest uses a service worker and the side panel', () => {
  assert.equal(base.background.service_worker, 'background/service-worker.js');
  assert.equal(base.side_panel.default_path, 'sidepanel/index.html');
  assert.ok(base.permissions.includes('sidePanel'));
});

test('firefox manifest swaps in what Firefox supports and nothing Chrome-only', () => {
  const m = firefoxManifest(base);
  assert.deepEqual(m.background, { scripts: ['background/service-worker.js'], type: 'module' });
  assert.equal('service_worker' in m.background, false);
  assert.equal(m.side_panel, undefined);
  assert.equal(m.sidebar_action.default_panel, 'sidepanel/index.html');
  assert.ok(!m.permissions.includes('sidePanel'));
  assert.match(m.browser_specific_settings.gecko.id, /^[a-z0-9._-]+@[a-z0-9._-]+$/);
  assert.deepEqual(m.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'] });
  // everything else is carried over untouched
  assert.deepEqual(m.content_scripts, base.content_scripts);
  assert.deepEqual(m.host_permissions, base.host_permissions);
  assert.deepEqual(m.optional_host_permissions, base.optional_host_permissions);
  assert.equal(base.background.service_worker, 'background/service-worker.js', 'the source manifest is not mutated');
});

test('build() output is complete and has no tests or secrets', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wald-build-'));
  try {
    const out = build('firefox', tmp);
    for (const f of ['manifest.json', 'background/service-worker.js', 'content/whatsapp.js', 'lib/extract.js', 'lib/sheets.js', 'lib/view.js', 'sidepanel/index.html', 'sidepanel/panel.js', 'sidepanel/panel.css', 'icons/icon48.png']) {
      assert.ok(fs.existsSync(path.join(out, f)), `missing ${f}`);
    }
    assert.ok(!fs.existsSync(path.join(out, 'tests')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the committed dist/firefox is up to date with the source', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wald-fresh-'));
  try {
    const fresh = build('firefox', tmp);
    const committed = path.join(ROOT, 'dist/firefox');
    assert.ok(fs.existsSync(committed), 'dist/firefox is missing: run `npm run build:firefox`');
    const list = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();
    assert.deepEqual(list(committed), list(fresh));
    for (const f of list(fresh)) {
      assert.ok(fs.readFileSync(path.join(fresh, f)).equals(fs.readFileSync(path.join(committed, f))), `dist/firefox/${f} is stale: run \`npm run build:firefox\``);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
