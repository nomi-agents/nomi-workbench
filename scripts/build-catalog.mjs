import fs from 'node:fs';
import path from 'node:path';
import { buildZipFromDir, sha256 } from './zip.mjs';
import { loadVendorRecord } from './validate.mjs';

const repo = process.env.GITHUB_REPOSITORY || 'nomi-agents/nomi-workbench';
const baseUrl =
  process.env.CATALOG_BASE_URL || `https://github.com/${repo}/releases/download/catalog`;
const dist = path.resolve('dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

function computeTier(m) {
  const perms = m.permissions || [];
  if (perms.some((p) => p === 'cli:spawn' || p === 'hooks:process' || p === 'service:native' || p.startsWith('fs:'))) {
    return 'native';
  }
  if (
    perms.some(
      (p) =>
        p === 'ui:css' ||
        p === 'ui:slots' ||
        p === 'background:sandbox-html' ||
        p === 'hooks:wasm' ||
        p.startsWith('network:') ||
        p.startsWith('bridge:'),
    ) ||
    (m.contributes?.studios?.length || 0) > 0 ||
    (m.contributes?.uiSlots?.length || 0) > 0
  ) {
    return 'sandboxed';
  }
  return 'safe';
}

function vendorMetaOf(pluginId) {
  if (!String(pluginId || '').startsWith('vendor.')) return {};
  const slug = pluginId.slice('vendor.'.length);
  const vendor = loadVendorRecord(slug);
  if (!vendor) return {};
  return {
    vendorId: vendor.vendorId,
    ...(vendor.presetId ? { presetId: vendor.presetId } : {}),
  };
}

function computeTags(m, tagsBase = ['workbench']) {
  const tags = [...tagsBase];
  if (m.contributes?.studios?.length) tags.push('studio');
  if (m.contributes?.uiSlots?.length) tags.push('page');
  const perms = m.permissions || [];
  if (m.contributes?.providers?.length || perms.includes('bridge:providers.connect')) {
    tags.push('provider-suite');
  }
  const hasTeamSlot = (m.contributes?.uiSlots || []).some((s) => String(s.id || '').includes('team'));
  if (m.teamEdition || hasTeamSlot) {
    tags.push('team-edition');
  }
  return [...new Set(tags)];
}

const entries = [];

// 轨道 A：仓内托管插件 plugins/*
for (const [group, tagsBase] of [['plugins', ['workbench']]]) {
  if (!fs.existsSync(group)) continue;
  for (const name of fs.readdirSync(group).sort()) {
    const srcDir = path.join(group, name);
    if (!fs.statSync(srcDir).isDirectory()) continue;
    const bundleDir =
      group === 'plugins' && fs.existsSync(path.join(srcDir, 'dist', 'manifest.json'))
        ? path.join(srcDir, 'dist')
        : srcDir;
    const mp = path.join(bundleDir, 'manifest.json');
    if (!fs.existsSync(mp)) continue;

    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    const zip = buildZipFromDir(bundleDir);
    const archiveName = `${m.id}.nomiplugin`;
    fs.writeFileSync(path.join(dist, archiveName), zip);

    let previewUrl;
    for (const candidate of ['preview.webp', 'preview.png', 'preview.svg', 'icon.svg']) {
      const p = path.join(srcDir, candidate);
      if (fs.existsSync(p)) {
        const ext = path.extname(candidate);
        const pn = `${m.id}-preview${ext}`;
        fs.copyFileSync(p, path.join(dist, pn));
        previewUrl = `${baseUrl}/${pn}`;
        break;
      }
    }

    const capabilities = [
      ...new Set((m.contributes?.studios || []).flatMap((s) => s.capabilities || [])),
    ];

    entries.push({
      id: m.id,
      version: m.version,
      kind: 'workbench',
      ...vendorMetaOf(m.id),
      ...(previewUrl ? { previewUrl } : {}),
      ...(capabilities.length ? { capabilities } : {}),
      packageBytes: zip.length,
      license: m.license || 'MIT',
      tier: computeTier(m),
      author: m.author || 'Nomi Team',
      name: m.name,
      description: m.description,
      tags: computeTags(m, tagsBase),
      downloadUrl: `${baseUrl}/${archiveName}`,
      sha256: sha256(zip),
    });
  }
}

// 轨道 B：外部仓库指针 catalog/*.json
if (fs.existsSync('catalog')) {
  for (const file of fs.readdirSync('catalog').sort()) {
    if (!file.endsWith('.json')) continue;
    const ptr = JSON.parse(fs.readFileSync(path.join('catalog', file), 'utf8'));
    const tags = [...new Set([...(ptr.tags || ['workbench']), 'external'])];
    entries.push({
      id: ptr.id,
      version: ptr.version,
      kind: 'workbench',
      ...vendorMetaOf(ptr.id),
      ...(ptr.previewUrl ? { previewUrl: ptr.previewUrl } : {}),
      ...(ptr.capabilities ? { capabilities: ptr.capabilities } : {}),
      ...(ptr.packageBytes ? { packageBytes: ptr.packageBytes } : {}),
      license: ptr.license || 'MIT',
      tier: ptr.tier || 'sandboxed',
      author: ptr.author || ptr.repo,
      name: ptr.name,
      description: ptr.description,
      tags,
      downloadUrl: ptr.downloadUrl,
      sha256: ptr.sha256,
      repo: ptr.repo,
      commit: ptr.commit,
    });
  }
}

fs.writeFileSync(
  path.join(dist, 'catalog.json'),
  `${JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), plugins: entries }, null, 2)}\n`,
);
console.log(`Built catalog with ${entries.length} entries -> dist/catalog.json`);
