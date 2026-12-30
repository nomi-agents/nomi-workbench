import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { buildZipFromDir, sha256 } from './zip.mjs';

const pluginDir = path.resolve('plugins/vendor.routerone');
const devDistDir = path.join(pluginDir, 'dist-dev');
const outDir = path.resolve('dist-dev');
const archivePath = path.join(outDir, 'vendor.routerone.dev.nomiplugin');

console.log('==> Building vendor.routerone (dev mode)');
const res = spawnSync('npx', ['vite', 'build'], {
  cwd: pluginDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    NOMI_ROUTERONE_ENV: 'dev',
  },
});
if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

const manifestPath = path.join(devDistDir, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`Missing ${manifestPath}`);
  process.exit(1);
}

const zip = buildZipFromDir(devDistDir);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(archivePath, zip);
console.log(
  `Packed dev plugin -> ${archivePath} (${zip.length} bytes, sha256=${sha256(zip)})`,
);
