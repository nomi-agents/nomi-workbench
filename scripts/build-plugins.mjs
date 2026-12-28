import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const pluginsDir = path.resolve('plugins');
if (!fs.existsSync(pluginsDir)) {
  console.log('No plugins/ directory found.');
  process.exit(0);
}

for (const name of fs.readdirSync(pluginsDir).sort()) {
  const dir = path.join(pluginsDir, name);
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) continue;
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (!pkg.scripts?.build) continue;
  console.log(`==> Building ${name}`);
  const res = spawnSync('npm', ['run', 'build'], {
    cwd: dir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}
