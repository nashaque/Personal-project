// Builds browser-specific copies of the extension into dist/<target>/.
//   node scripts/build.mjs firefox      (default: both)
//   node scripts/build.mjs chrome
// The repo root is already loadable in Chrome as-is; "chrome" just gives a clean copy without tests.
// Firefox needs a different manifest: background *scripts* instead of a service worker, a
// *sidebar* instead of Chrome's side panel, and an add-on ID.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CODE_DIRS = ['background', 'content', 'icons', 'lib', 'sidepanel'];

export function firefoxManifest(base) {
  const m = structuredClone(base);
  m.permissions = m.permissions.filter((p) => p !== 'sidePanel');
  m.background = { scripts: [base.background.service_worker], type: 'module' };
  delete m.side_panel;
  m.sidebar_action = {
    default_title: 'Links Digest',
    default_panel: base.side_panel.default_path,
    default_icon: { 16: base.icons['16'], 48: base.icons['48'] },
    open_at_install: false,
  };
  m.action = { ...m.action, default_icon: { 16: base.icons['16'], 48: base.icons['48'] } };
  m.browser_specific_settings = {
    gecko: {
      id: 'whatsapp-links-digest@local',
      strict_min_version: '140.0',
      // Nothing is sent to the developer. The only network calls are the pages you choose to read
      // and the Google Sheet script you set up yourself.
      data_collection_permissions: { required: ['none'] },
    },
    // Android has no sidebars, so this is desktop-only in practice; keep the manifest consistent anyway.
    gecko_android: { strict_min_version: '142.0' },
  };
  return m;
}

export function build(target, outRoot = path.join(ROOT, 'dist')) {
  const out = path.join(outRoot, target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const d of CODE_DIRS) fs.cpSync(path.join(ROOT, d), path.join(out, d), { recursive: true });
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const manifest = target === 'firefox' ? firefoxManifest(base) : base;
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2] || 'all';
  for (const t of arg === 'all' ? ['chrome', 'firefox'] : [arg]) {
    if (!['chrome', 'firefox'].includes(t)) throw new Error(`unknown target: ${t}`);
    console.log('built', path.relative(process.cwd(), build(t)));
  }
}
