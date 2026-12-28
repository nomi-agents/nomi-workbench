import fs from 'node:fs';
import path from 'node:path';
import { buildZipFromDir } from './zip.mjs';

const target = process.argv[2];
if (!target) {
  console.error('Usage: node scripts/pack.mjs <plugin-dist-dir> [out.nomiplugin]');
  process.exit(1);
}
const absDir = path.resolve(target);
const manifestPath = path.join(absDir, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`Missing manifest.json in ${absDir}`);
  process.exit(1);
}
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const outFile = process.argv[3] ? path.resolve(process.argv[3]) : path.resolve(`${m.id}.nomiplugin`);
const zip = buildZipFromDir(absDir);
fs.writeFileSync(outFile, zip);
console.log(`Packed ${m.id}@${m.version} -> ${outFile} (${zip.length} bytes)`);
