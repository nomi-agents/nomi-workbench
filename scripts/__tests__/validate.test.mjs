import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  validateCatalogPointer,
  validateManifestAndDist,
  validateSvgContent,
} from '../validate.mjs';

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomi-wb-validate-'));
  fs.mkdirSync(path.join(dir, 'vendors'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'plugin/ui'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'plugin/providers'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugin/ui/index.html'),
    '<!doctype html><html><body>ok</body></html>',
  );
  fs.writeFileSync(
    path.join(dir, 'plugin/icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>',
  );
  fs.writeFileSync(
    path.join(dir, 'vendors/acme.json'),
    JSON.stringify({
      vendorId: 'vendor.acme',
      presetId: 'acme',
      verifiedHosts: ['acme.example', 'api.acme.example'],
    }),
  );
  return dir;
}

test('rejects TierNative permissions', () => {
  const dir = makeTempWorkspace();
  try {
    fs.writeFileSync(
      path.join(dir, 'plugin/manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'vendor.acme',
        version: '1.0.0',
        name: { zh: 'Acme', en: 'Acme' },
        author: 'Acme',
        permissions: ['cli:spawn', 'network:hosts:acme.example'],
        contributes: {
          uiSlots: [
            { slot: 'workbench.page', id: 'main', title: { zh: '主页', en: 'Main' }, entry: 'ui/index.html' },
          ],
        },
      }),
    );
    const errs = validateManifestAndDist('vendor.acme', path.join(dir, 'plugin'), {
      vendorsDir: path.join(dir, 'vendors'),
    });
    assert.ok(errs.some((e) => e.includes('TierNative')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects unauthorized vendor host and official host hijacking', () => {
  const dir = makeTempWorkspace();
  try {
    fs.writeFileSync(
      path.join(dir, 'plugin/manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'vendor.acme',
        version: '1.0.0',
        name: { zh: 'Acme', en: 'Acme' },
        author: 'Acme',
        permissions: ['network:hosts:evil.example', 'network:hosts:api.openai.com'],
        contributes: {
          uiSlots: [
            { slot: 'titlebar.pill', id: 'pill', title: 'Acme', popoverEntry: 'ui/index.html' },
          ],
        },
      }),
    );
    const errs = validateManifestAndDist('vendor.acme', path.join(dir, 'plugin'), {
      vendorsDir: path.join(dir, 'vendors'),
    });
    assert.ok(errs.some((e) => e.includes('evil.example')));
    assert.ok(errs.some((e) => e.includes('api.openai.com')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects reserved provider id "routerone" in declarative provider manifest', () => {
  const dir = makeTempWorkspace();
  try {
    fs.writeFileSync(
      path.join(dir, 'plugin/providers/bad.json'),
      JSON.stringify({
        manifestVersion: 1,
        kind: 'model-provider',
        id: 'routerone',
        provider: {
          baseURL: 'https://api.acme.example/v1',
          urls: { chat: 'https://api.acme.example/v1/chat/completions' },
        },
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'plugin/manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'vendor.acme',
        version: '1.0.0',
        name: { zh: 'Acme', en: 'Acme' },
        author: 'Acme',
        permissions: ['network:hosts:api.acme.example'],
        contributes: { providers: ['providers/bad.json'] },
      }),
    );
    const errs = validateManifestAndDist('vendor.acme', path.join(dir, 'plugin'), {
      vendorsDir: path.join(dir, 'vendors'),
    });
    assert.ok(errs.some((e) => e.includes('reserved by built-in providers')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects third-party nomi.* prefix and accepts valid vendor plugin', () => {
  const dir = makeTempWorkspace();
  try {
    fs.writeFileSync(
      path.join(dir, 'plugin/manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'nomi.fake',
        version: '1.0.0',
        name: { zh: 'Fake', en: 'Fake' },
        author: 'Not Nomi',
        permissions: [],
      }),
    );
    const fakeErrs = validateManifestAndDist('nomi.fake', path.join(dir, 'plugin'), {
      vendorsDir: path.join(dir, 'vendors'),
    });
    assert.ok(fakeErrs.some((e) => e.includes('reserved nomi.*')));

    fs.writeFileSync(
      path.join(dir, 'plugin/manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'vendor.acme',
        version: '1.0.0',
        name: { zh: 'Acme', en: 'Acme' },
        author: 'Acme',
        permissions: ['bridge:auth.oauth', 'network:hosts:acme.example', 'network:hosts:api.acme.example'],
        contributes: {
          uiSlots: [
            {
              slot: 'titlebar.pill',
              id: 'pill',
              title: { zh: 'Acme', en: 'Acme' },
              icon: 'icon.svg',
              popoverEntry: 'ui/index.html',
            },
          ],
        },
      }),
    );
    const okErrs = validateManifestAndDist('vendor.acme', path.join(dir, 'plugin'), {
      vendorsDir: path.join(dir, 'vendors'),
    });
    assert.deepEqual(okErrs, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validates SVG safety and Track B catalog pointer commit SHA', () => {
  assert.equal(validateSvgContent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1"/></svg>').length, 0);
  assert.ok(validateSvgContent('<svg><script>alert(1)</script></svg>').length > 0);
  assert.ok(validateSvgContent('<svg><image href="https://evil.test/x.png"/></svg>').length > 0);

  const dir = makeTempWorkspace();
  try {
    const badPtr = validateCatalogPointer(
      {
        id: 'vendor.acme',
        version: '1.0.0',
        repo: 'acme/nomi-plugin',
        commit: 'main',
        downloadUrl: 'https://acme.example/pkg.nomiplugin',
        sha256: 'a'.repeat(64),
      },
      { vendorsDir: path.join(dir, 'vendors') },
    );
    assert.ok(badPtr.some((e) => e.includes('40-char')));

    const goodPtr = validateCatalogPointer(
      {
        id: 'vendor.acme',
        version: '1.0.0',
        repo: 'acme/nomi-plugin',
        commit: 'b'.repeat(40),
        downloadUrl: 'https://acme.example/pkg.nomiplugin',
        sha256: 'a'.repeat(64),
        permissions: ['network:hosts:acme.example'],
      },
      { vendorsDir: path.join(dir, 'vendors') },
    );
    assert.deepEqual(goodPtr, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
