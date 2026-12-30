import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../..');

test('artifact-library and spatial-canvas versions are bumped', () => {
  const vaultManifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'plugins/nomi.artifact-library/manifest.json'), 'utf8'),
  );
  const canvasManifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'plugins/nomi.studio.canvas/manifest.json'), 'utf8'),
  );
  assert.equal(vaultManifest.version, '1.0.1');
  assert.equal(canvasManifest.version, '1.0.4');
});

test('built routerone bundles use dedicated secret capture and independent default model RPC', () => {
  for (const rel of [
    'plugins/vendor.routerone/dist/ui/index.html',
    'plugins/vendor.routerone/dist-dev/ui/index.html',
  ]) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `missing built bundle: ${rel}`);
    const html = fs.readFileSync(full, 'utf8');
    assert.ok(!html.includes('captureSecret'), `${rel} must not use captureSecret on net.request`);
    assert.ok(
      html.includes('secrets.captureFromEndpoint'),
      `${rel} must call secrets.captureFromEndpoint`,
    );
    assert.ok(
      html.includes('providers.setDefaultModel'),
      `${rel} must call providers.setDefaultModel`,
    );
  }
});
