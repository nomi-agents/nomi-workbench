import fs from 'node:fs';
import path from 'node:path';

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

export function emitNomiPluginBundle(here: string) {
  return {
    name: 'emit-nomiplugin-bundle-assets',
    closeBundle() {
      const distRoot = path.join(here, 'dist');
      const uiRoot = path.join(distRoot, 'ui');
      fs.mkdirSync(distRoot, { recursive: true });

      for (const file of ['manifest.json', 'icon.svg', 'preview.webp', 'preview.png', 'preview.svg']) {
        const src = path.join(here, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(distRoot, file));
        }
      }
      for (const dir of ['icons', 'providers', 'commands', 'skills', 'themes', 'agents']) {
        const src = path.join(here, dir);
        if (fs.existsSync(src)) {
          copyDirRecursive(src, path.join(distRoot, dir));
        }
      }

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
        throw new Error(`${path.basename(here)} dist/ui/index.html still references external ./assets/`);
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
