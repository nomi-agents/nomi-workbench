import fs from 'node:fs';
import path from 'node:path';

const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const PERM_RE = /^[a-z0-9][a-z0-9:*._-]{1,95}$/;
const MAX_UI_HTML_BYTES = 8 * 1024 * 1024;

let errors = 0;
function fail(scope, msg) {
  errors += 1;
  console.error(`[ERROR] ${scope}: ${msg}`);
}

function validateManifestAndDist(scope, distDir) {
  const manifestPath = path.join(distDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    fail(scope, `missing ${manifestPath} (run npm run build:plugins first)`);
    return;
  }
  let m;
  try {
    m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    fail(scope, `invalid manifest.json: ${err.message}`);
    return;
  }
  if (m.schemaVersion !== 1) fail(scope, `schemaVersion must be 1, got ${m.schemaVersion}`);
  if (!ID_RE.test(m.id || '')) fail(scope, `invalid plugin id: ${m.id}`);
  if (!m.version || typeof m.version !== 'string') fail(scope, 'missing version');
  if (!m.name || (!m.name.zh && !m.name.en)) fail(scope, 'name must include zh or en');
  for (const perm of m.permissions || []) {
    if (!PERM_RE.test(perm)) fail(scope, `invalid permission: ${perm}`);
  }
  const entries = [
    ...(m.contributes?.studios || []).map((s) => s.entry),
    ...(m.contributes?.uiSlots || []).map((s) => s.entry),
  ];
  for (const entry of entries) {
    const filePath = path.join(distDir, entry);
    if (!fs.existsSync(filePath)) {
      fail(scope, `missing entry file: ${entry}`);
      continue;
    }
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_UI_HTML_BYTES) {
      fail(scope, `entry ${entry} exceeds ${MAX_UI_HTML_BYTES} bytes`);
    }
    if (entry.endsWith('.html') || entry.endsWith('.htm')) {
      const html = fs.readFileSync(filePath, 'utf8');
      if (/(?:src|href)=["']\.\/assets\//i.test(html)) {
        fail(scope, `entry ${entry} still references external ./assets/`);
      }
    }
  }
}

for (const group of ['plugins', 'templates']) {
  if (!fs.existsSync(group)) continue;
  for (const name of fs.readdirSync(group).sort()) {
    const dir = path.join(group, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const distDir = group === 'plugins' && fs.existsSync(path.join(dir, 'dist'))
      ? path.join(dir, 'dist')
      : dir;
    if (fs.existsSync(path.join(distDir, 'manifest.json'))) {
      validateManifestAndDist(`${group}/${name}`, distDir);
    } else if (group === 'plugins') {
      fail(`${group}/${name}`, 'missing dist/manifest.json (run npm run build:plugins)');
    }
  }
}

if (errors > 0) {
  console.error(`Validation failed with ${errors} error(s).`);
  process.exit(1);
}
console.log('All workbench plugins and templates validated successfully.');
