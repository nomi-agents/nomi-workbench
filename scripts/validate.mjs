import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
export const PERM_RE = /^[a-z0-9][a-zA-Z0-9:*._-]{1,95}$/;
export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
export const SHA256_RE = /^[0-9a-f]{64}$/;
export const MAX_UI_HTML_BYTES = 8 * 1024 * 1024;
export const MAX_SVG_BYTES = 64 * 1024;

export const RESERVED_PROVIDER_IDS = new Set([
  'custom',
  'openai',
  'anthropic',
  'gemini',
  'deepseek',
  'kimi',
  'zhipu',
  'zhipu-coding',
  'qwen',
  'qwen-coding',
  'doubao',
  'minimax',
  'xai',
  'ollama',
  'lmstudio',
  'amux',
  'routerone',
  'nomi',
  'nomi-gateway',
]);

export const PROTECTED_OFFICIAL_HOSTS = [
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'api.deepseek.com',
  'api.moonshot.cn',
  'api.moonshot.ai',
  'open.bigmodel.cn',
  'dashscope.aliyuncs.com',
  'coding.dashscope.aliyuncs.com',
  'ark.cn-beijing.volces.com',
  'api.minimax.cn',
  'api.minimaxi.com',
  'api.minimax.io',
  'api.x.ai',
];

export function isTierNativePermission(perm) {
  return (
    perm === 'cli:spawn' ||
    perm === 'hooks:process' ||
    perm === 'service:native' ||
    perm.startsWith('fs:')
  );
}

export function isOfficialProtectedHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  return PROTECTED_OFFICIAL_HOSTS.some((off) => h === off || h.endsWith(`.${off}`));
}

export function validateSvgContent(svg, scope = 'svg') {
  const errors = [];
  if (!svg || !svg.trim()) {
    errors.push(`${scope}: empty SVG`);
    return errors;
  }
  if (Buffer.byteLength(svg, 'utf8') > MAX_SVG_BYTES) {
    errors.push(`${scope}: SVG exceeds ${MAX_SVG_BYTES} bytes`);
  }
  if (!/<svg[\s>]/i.test(svg)) errors.push(`${scope}: missing <svg> element`);
  if (/<(?:script|foreignObject|iframe)\b/i.test(svg)) {
    errors.push(`${scope}: forbidden active tag in SVG`);
  }
  if (/\bon[a-z]+\s*=/i.test(svg)) errors.push(`${scope}: inline event handlers forbidden in SVG`);
  if (/(?:javascript|data):/i.test(svg)) errors.push(`${scope}: javascript:/data: URIs forbidden in SVG`);
  const httpRe = /https?:\/\//gi;
  let m;
  while ((m = httpRe.exec(svg)) !== null) {
    const rest = svg.slice(m.index).toLowerCase();
    if (!rest.startsWith('http://www.w3.org/2000/svg')) {
      errors.push(`${scope}: external http(s) reference forbidden in SVG`);
      break;
    }
  }
  return errors;
}

function extractHost(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function loadVendorRecord(vendorSlug, vendorsDir = path.resolve('vendors')) {
  const file = path.join(vendorsDir, `${vendorSlug}.json`);
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  return parsed;
}

export function validateVendorHosts(pluginId, hosts, vendorsDir = path.resolve('vendors')) {
  const errors = [];
  for (const h of hosts) {
    if (isOfficialProtectedHost(h)) {
      errors.push(`cannot claim protected official host: ${h}`);
    }
  }
  if (!pluginId.startsWith('vendor.')) return errors;
  const slug = pluginId.slice('vendor.'.length);
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    errors.push(`invalid vendor slug in id: ${pluginId}`);
    return errors;
  }
  const vendor = loadVendorRecord(slug, vendorsDir);
  if (!vendor) {
    errors.push(`missing vendor registry file vendors/${slug}.json`);
    return errors;
  }
  if (vendor.vendorId !== pluginId) {
    errors.push(`vendors/${slug}.json vendorId (${vendor.vendorId}) must equal ${pluginId}`);
  }
  if (!Array.isArray(vendor.verifiedHosts) || vendor.verifiedHosts.length === 0) {
    errors.push(`vendors/${slug}.json must declare non-empty verifiedHosts`);
    return errors;
  }
  const allowed = new Set(vendor.verifiedHosts.map((h) => String(h).trim().toLowerCase()));
  for (const h of hosts) {
    const norm = String(h).trim().toLowerCase();
    if (!allowed.has(norm)) {
      errors.push(`host "${norm}" is not in vendors/${slug}.json verifiedHosts`);
    }
  }
  return errors;
}

export function validateCatalogPointer(entry, { scope = 'catalog', vendorsDir = path.resolve('vendors') } = {}) {
  const errors = [];
  const add = (msg) => errors.push(`${scope}: ${msg}`);
  if (!entry || typeof entry !== 'object') {
    add('must be an object');
    return errors;
  }
  if (!ID_RE.test(entry.id || '')) add(`invalid plugin id: ${entry.id}`);
  if (String(entry.id || '').startsWith('nomi.')) {
    add('third-party catalog pointer cannot use reserved nomi.* prefix');
  }
  if (!entry.version || typeof entry.version !== 'string') add('missing version');
  if (!REPO_RE.test(entry.repo || '')) add(`invalid repo format: ${entry.repo}`);
  if (!COMMIT_SHA_RE.test(entry.commit || '')) {
    add(`commit must be a 40-char lowercase hex SHA (branches/tags forbidden): ${entry.commit}`);
  }
  if (typeof entry.downloadUrl !== 'string' || !entry.downloadUrl.startsWith('https://')) {
    add('downloadUrl must use https://');
  }
  if (!SHA256_RE.test(entry.sha256 || '')) {
    add(`sha256 must be a 64-char lowercase hex digest: ${entry.sha256}`);
  }
  const perms = Array.isArray(entry.permissions) ? entry.permissions : [];
  for (const perm of perms) {
    if (!PERM_RE.test(perm)) add(`invalid permission: ${perm}`);
    if (isTierNativePermission(perm)) add(`TierNative permission forbidden: ${perm}`);
  }
  const hosts = perms
    .filter((p) => typeof p === 'string' && p.startsWith('network:hosts:'))
    .map((p) => p.slice('network:hosts:'.length).trim().toLowerCase());
  for (const msg of validateVendorHosts(String(entry.id || ''), hosts, vendorsDir)) {
    add(msg);
  }
  return errors;
}

function validateTitle(title) {
  if (typeof title === 'string') return title.trim().length > 0;
  if (title && typeof title === 'object') {
    return Boolean(
      (typeof title.zh === 'string' && title.zh.trim()) ||
        (typeof title.en === 'string' && title.en.trim()),
    );
  }
  return false;
}

export function validateManifestAndDist(
  scope,
  distDir,
  { group = 'plugins', vendorsDir = path.resolve('vendors'), manifestOverride = null } = {},
) {
  const errors = [];
  const add = (msg) => errors.push(`[ERROR] ${scope}: ${msg}`);

  let m = manifestOverride;
  if (!m) {
    const manifestPath = path.join(distDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      add(`missing ${manifestPath} (run npm run build:plugins first)`);
      return errors;
    }
    try {
      m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      add(`invalid manifest.json: ${err.message}`);
      return errors;
    }
  }

  if (m.schemaVersion !== 1) add(`schemaVersion must be 1, got ${m.schemaVersion}`);
  if (!ID_RE.test(m.id || '')) add(`invalid plugin id: ${m.id}`);
  if (!m.version || typeof m.version !== 'string') add('missing version');
  if (!m.name || (!m.name.zh && !m.name.en)) add('name must include zh or en');

  if (String(m.id || '').startsWith('nomi.')) {
    if (group !== 'plugins' || m.author !== 'Nomi Team') {
      add('reserved nomi.* prefix is restricted to official Nomi Team plugins');
    }
  }

  const declaredHosts = [];
  for (const perm of m.permissions || []) {
    if (!PERM_RE.test(perm)) add(`invalid permission: ${perm}`);
    if (isTierNativePermission(perm)) add(`TierNative permission is forbidden in workbench: ${perm}`);
    if (typeof perm === 'string' && perm.startsWith('network:hosts:')) {
      declaredHosts.push(perm.slice('network:hosts:'.length).trim().toLowerCase());
    }
  }

  const rootIcon = path.join(distDir, 'icon.svg');
  if (fs.existsSync(rootIcon)) {
    for (const msg of validateSvgContent(fs.readFileSync(rootIcon, 'utf8'), 'icon.svg')) {
      add(msg);
    }
  }

  const entryPaths = [];
  for (const st of m.contributes?.studios || []) {
    if (st.entry) entryPaths.push(st.entry);
    if (st.icon) {
      const iconPath = path.join(distDir, st.icon);
      if (!fs.existsSync(iconPath)) add(`missing studio icon: ${st.icon}`);
      else if (st.icon.toLowerCase().endsWith('.svg')) {
        for (const msg of validateSvgContent(fs.readFileSync(iconPath, 'utf8'), st.icon)) {
          add(msg);
        }
      }
    }
  }

  for (const slot of m.contributes?.uiSlots || []) {
    if (!validateTitle(slot.title)) {
      add(`uiSlot "${slot.id}" must have a non-empty string or {zh,en} title`);
    }
    const slotEntries = [slot.entry, slot.popoverEntry, slot.modalEntry].filter(Boolean);
    if (slotEntries.length === 0) {
      add(`uiSlot "${slot.id}" must declare at least one of entry, popoverEntry, modalEntry`);
    }
    entryPaths.push(...slotEntries);
    if (slot.icon) {
      if (!slot.icon.toLowerCase().endsWith('.svg')) {
        add(`uiSlot "${slot.id}" icon must be a .svg file`);
      } else {
        const iconPath = path.join(distDir, slot.icon);
        if (!fs.existsSync(iconPath)) {
          add(`missing uiSlot icon: ${slot.icon}`);
        } else {
          for (const msg of validateSvgContent(fs.readFileSync(iconPath, 'utf8'), slot.icon)) {
            add(msg);
          }
        }
      }
    }
  }

  for (const entry of entryPaths) {
    const filePath = path.join(distDir, entry);
    if (!fs.existsSync(filePath)) {
      add(`missing entry file: ${entry}`);
      continue;
    }
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_UI_HTML_BYTES) {
      add(`entry ${entry} exceeds ${MAX_UI_HTML_BYTES} bytes`);
    }
    if (entry.endsWith('.html') || entry.endsWith('.htm')) {
      const html = fs.readFileSync(filePath, 'utf8');
      if (/(?:src|href)=["']\.\/assets\//i.test(html)) {
        add(`entry ${entry} still references external ./assets/`);
      }
    }
  }

  for (const rel of m.contributes?.providers || []) {
    const pFile = path.join(distDir, rel);
    if (!fs.existsSync(pFile)) {
      add(`missing provider manifest: ${rel}`);
      continue;
    }
    let pm;
    try {
      pm = JSON.parse(fs.readFileSync(pFile, 'utf8'));
    } catch (err) {
      add(`invalid provider JSON ${rel}: ${err.message}`);
      continue;
    }
    if (pm.manifestVersion !== 1) add(`${rel}: manifestVersion must be 1`);
    if (pm.kind !== 'model-provider') add(`${rel}: kind must be "model-provider"`);
    if (RESERVED_PROVIDER_IDS.has(String(pm.id || ''))) {
      add(`${rel}: provider id "${pm.id}" is reserved by built-in providers`);
    }
    if (pm.icon?.file) {
      const pIcon = path.join(path.dirname(pFile), pm.icon.file);
      if (!fs.existsSync(pIcon)) add(`${rel}: missing provider icon ${pm.icon.file}`);
      else {
        for (const msg of validateSvgContent(fs.readFileSync(pIcon, 'utf8'), `${rel}:${pm.icon.file}`)) {
          add(msg);
        }
      }
    }
    const prov = pm.provider || {};
    if (prov.baseURL) declaredHosts.push(extractHost(prov.baseURL));
    for (const u of Object.values(prov.urls || {})) {
      if (typeof u === 'string') declaredHosts.push(extractHost(u));
    }
    if (prov.balance?.url) declaredHosts.push(extractHost(prov.balance.url));
    for (const h of prov.hosts || []) declaredHosts.push(String(h).trim().toLowerCase());
  }

  const uniqueHosts = [...new Set(declaredHosts.filter(Boolean))];
  for (const msg of validateVendorHosts(String(m.id || ''), uniqueHosts, vendorsDir)) {
    add(msg);
  }

  return errors;
}

function runCli() {
  const allErrors = [];
  for (const group of ['plugins', 'templates']) {
    if (!fs.existsSync(group)) continue;
    for (const name of fs.readdirSync(group).sort()) {
      const dir = path.join(group, name);
      if (!fs.statSync(dir).isDirectory()) continue;
      const distDir =
        group === 'plugins' && fs.existsSync(path.join(dir, 'dist'))
          ? path.join(dir, 'dist')
          : dir;
      if (fs.existsSync(path.join(distDir, 'manifest.json'))) {
        allErrors.push(...validateManifestAndDist(`${group}/${name}`, distDir, { group }));
      } else if (group === 'plugins') {
        allErrors.push(`[ERROR] ${group}/${name}: missing dist/manifest.json (run npm run build:plugins)`);
      }
    }
  }

  if (fs.existsSync('catalog')) {
    for (const file of fs.readdirSync('catalog').sort()) {
      if (!file.endsWith('.json')) continue;
      const full = path.join('catalog', file);
      try {
        const entry = JSON.parse(fs.readFileSync(full, 'utf8'));
        for (const msg of validateCatalogPointer(entry, { scope: `catalog/${file}` })) {
          allErrors.push(`[ERROR] ${msg}`);
        }
      } catch (err) {
        allErrors.push(`[ERROR] catalog/${file}: invalid JSON: ${err.message}`);
      }
    }
  }

  if (allErrors.length > 0) {
    for (const line of allErrors) console.error(line);
    console.error(`Validation failed with ${allErrors.length} error(s).`);
    process.exit(1);
  }
  console.log('All workbench plugins, templates, and catalog entries validated successfully.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
