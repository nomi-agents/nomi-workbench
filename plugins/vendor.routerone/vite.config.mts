import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { emitNomiPluginBundle } from '../../shared/vite-plugin-bundle.mts';

const here = path.dirname(fileURLToPath(import.meta.url));
const isDevPlugin = process.env.NOMI_ROUTERONE_ENV === 'dev';

function copyDirRecursive(src: string, dest: string) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursive(from, to);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

function emitRouterOneDevBundle() {
  return {
    name: 'emit-routerone-dev-bundle',
    closeBundle() {
      const distRoot = path.join(here, 'dist-dev');
      const uiRoot = path.join(distRoot, 'ui');
      fs.mkdirSync(distRoot, { recursive: true });

      for (const file of ['icon.svg', 'preview.webp', 'preview.png', 'preview.svg']) {
        const src = path.join(here, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(distRoot, file));
        }
      }
      for (const dir of ['icons', 'commands']) {
        const src = path.join(here, dir);
        if (fs.existsSync(src)) {
          copyDirRecursive(src, path.join(distRoot, dir));
        }
      }

      const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
      manifest.id = 'vendor.routerone.dev';
      manifest.name = {
        zh: 'RouterOne 团队版 (Dev)',
        en: 'RouterOne Team Edition (Dev)',
      };
      const perms = new Set<string>(manifest.permissions || []);
      perms.add('network:hosts:localhost');
      perms.add('network:hosts:127.0.0.1');
      manifest.permissions = [...perms];
      if (manifest.contributes) {
        delete manifest.contributes.providers;
      }
      fs.writeFileSync(path.join(distRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

      const indexPath = path.join(uiRoot, 'index.html');
      if (!fs.existsSync(indexPath)) return;
      let html = fs.readFileSync(indexPath, 'utf8');
      const inlinedFiles = new Set<string>();

      html = html.replace(
        /<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']\.\/(assets\/[^"']+\.css)["'][^>]*>/gi,
        (_match, rel: string) => {
          const filePath = path.join(uiRoot, rel);
          const css = fs.readFileSync(filePath, 'utf8').replace(/<\/style/gi, '<\\/style');
          inlinedFiles.add(filePath);
          return `<style>\n${css}\n</style>`;
        },
      );

      html = html.replace(
        /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\.\/(assets\/[^"']+\.js)["'][^>]*><\/script>/gi,
        (_match, rel: string) => {
          const filePath = path.join(uiRoot, rel);
          const js = fs.readFileSync(filePath, 'utf8').replace(/<\/script/gi, '<\\/script');
          inlinedFiles.add(filePath);
          return `<script type="module">\n${js}\n</script>`;
        },
      );

      if (/(?:src|href)=["']\.\/assets\//i.test(html)) {
        throw new Error('vendor.routerone dist-dev/ui/index.html still references external ./assets/');
      }

      fs.writeFileSync(indexPath, html, 'utf8');
      for (const filePath of inlinedFiles) {
        fs.rmSync(filePath, { force: true });
      }
      const assetsDir = path.join(uiRoot, 'assets');
      if (fs.existsSync(assetsDir) && fs.readdirSync(assetsDir).length === 0) {
        fs.rmdirSync(assetsDir);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), isDevPlugin ? emitRouterOneDevBundle() : emitNomiPluginBundle(here)],
  base: './',
  define: {
    __ROUTERONE_DEV_BUILD__: JSON.stringify(isDevPlugin),
  },
  resolve: {
    alias: {
      '@nomi-ai/plugin-sdk/client': path.resolve(here, '../../shared/plugin-client/client.ts'),
      '@nomi-ai/plugin-sdk': path.resolve(here, '../../shared/plugin-client/index.ts'),
    },
  },
  build: {
    outDir: isDevPlugin ? 'dist-dev/ui' : 'dist/ui',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: path.join(here, 'index.html'),
    },
  },
});
