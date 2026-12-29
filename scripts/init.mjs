import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const val = argv[i + 1];
    if (val && !val.startsWith('--')) {
      out[key] = val;
      i += 1;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const template = args.template || 'custom-panel';
const vendor = (args.vendor || '').trim().toLowerCase();
const id = (args.id || (vendor ? `vendor.${vendor}` : '')).trim();
const host = (args.host || (vendor ? `api.${vendor}.com` : 'api.example.com')).trim().toLowerCase();
const name = args.name || vendor || id;

if (!id || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id)) {
  console.error(
    'Usage: npm run init -- --template <custom-panel|provider-suite> --id <plugin.id> [--vendor <slug>] [--host <api.example.com>]',
  );
  process.exit(1);
}

const pluginDir = path.resolve('plugins', id);
if (fs.existsSync(pluginDir)) {
  console.error(`Target directory already exists: ${pluginDir}`);
  process.exit(1);
}

fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });

if (template === 'provider-suite') {
  const slug = vendor || (id.startsWith('vendor.') ? id.slice('vendor.'.length) : id.replace(/[^a-z0-9-]/g, '-'));
  const providerId = `${slug}-suite`;
  fs.mkdirSync(path.join(pluginDir, 'providers'), { recursive: true });

  const vendorPath = path.resolve('vendors', `${slug}.json`);
  if (id.startsWith('vendor.') && !fs.existsSync(vendorPath)) {
    fs.mkdirSync(path.dirname(vendorPath), { recursive: true });
    fs.writeFileSync(
      vendorPath,
      `${JSON.stringify(
        {
          vendorId: `vendor.${slug}`,
          presetId: slug,
          displayName: name,
          homepage: `https://${host}`,
          verifiedHosts: [host],
        },
        null,
        2,
      )}\n`,
    );
    console.log(`Created vendor registry: ${vendorPath}`);
  }

  fs.writeFileSync(
    path.join(pluginDir, 'icon.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/><path d="M12 8v8"/></svg>\n`,
  );
  fs.copyFileSync(path.join(pluginDir, 'icon.svg'), path.join(pluginDir, 'providers', 'icon.svg'));

  fs.writeFileSync(
    path.join(pluginDir, 'providers', `${providerId}.json`),
    `${JSON.stringify(
      {
        manifestVersion: 1,
        kind: 'model-provider',
        id: providerId,
        version: '0.1.0',
        name,
        description: `${name} declarative model provider`,
        author: name,
        license: 'MIT',
        homepage: `https://${host}`,
        icon: { file: 'icon.svg' },
        provider: {
          protocol: 'openai-chat',
          baseURL: `https://${host}/v1`,
          urls: { chat: `https://${host}/v1/chat/completions` },
          hosts: [host],
        },
      },
      null,
      2,
    )}\n`,
  );

  fs.writeFileSync(
    path.join(pluginDir, 'manifest.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id,
        version: '0.1.0',
        bridgeApiVersion: '1.0',
        name: { zh: `${name} 套件`, en: `${name} Suite` },
        description: {
          zh: `${name} 订阅账单、API Key 治理与工作区集成`,
          en: `${name} billing, API key governance, and workspace integration`,
        },
        author: name,
        license: 'MIT',
        permissions: [
          'bridge:kv',
          'bridge:auth.oauth',
          'bridge:net.fetch',
          'bridge:providers.connect',
          'bridge:ui.dialog',
          'bridge:ui.openExternal',
          `network:hosts:${host}`,
        ],
        contributes: {
          providers: [`providers/${providerId}.json`],
          uiSlots: [
            {
              slot: 'titlebar.pill',
              id: 'workspace-pill',
              title: { zh: `${name} 状态`, en: `${name} Status` },
              icon: 'icon.svg',
              popoverEntry: 'ui/index.html',
              defaultSize: { width: 320, height: 360 },
              order: 40,
            },
            {
              slot: 'workbench.page',
              id: 'billing-hub',
              title: { zh: `${name} 账单`, en: `${name} Billing` },
              icon: 'icon.svg',
              entry: 'ui/index.html',
              order: 40,
            },
            {
              slot: 'settings.section',
              id: 'account-settings',
              title: { zh: `${name} 账号`, en: `${name} Account` },
              icon: 'icon.svg',
              entry: 'ui/index.html',
              category: 'provider-suites',
              order: 40,
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  );

  fs.writeFileSync(
    path.join(pluginDir, 'package.json'),
    `${JSON.stringify(
      {
        name: `@nomi-workbench/${id}`,
        version: '0.1.0',
        private: true,
        type: 'module',
        scripts: {
          build: 'vite build',
          typecheck: 'tsc --noEmit',
        },
      },
      null,
      2,
    )}\n`,
  );

  fs.writeFileSync(
    path.join(pluginDir, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          module: 'ESNext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          paths: {
            '@nomi-ai/plugin-sdk': ['../../shared/plugin-client/index.ts'],
            '@nomi-ai/plugin-sdk/client': ['../../shared/plugin-client/client.ts'],
          },
        },
        include: ['src'],
      },
      null,
      2,
    )}\n`,
  );

  fs.writeFileSync(
    path.join(pluginDir, 'index.html'),
    `<!doctype html>\n<html lang="zh-CN">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${name}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="./src/main.tsx"></script>\n  </body>\n</html>\n`,
  );

  fs.writeFileSync(
    path.join(pluginDir, 'vite.config.mts'),
    `import path from 'node:path';\nimport { fileURLToPath } from 'node:url';\nimport react from '@vitejs/plugin-react';\nimport { defineConfig } from 'vite';\nimport { emitNomiPluginBundle } from '../../shared/vite-plugin-bundle.mts';\n\nconst here = path.dirname(fileURLToPath(import.meta.url));\n\nexport default defineConfig({\n  plugins: [react(), emitNomiPluginBundle(here)],\n  base: './',\n  resolve: {\n    alias: {\n      '@nomi-ai/plugin-sdk/client': path.resolve(here, '../../shared/plugin-client/client.ts'),\n      '@nomi-ai/plugin-sdk': path.resolve(here, '../../shared/plugin-client/index.ts'),\n    },\n  },\n  build: {\n    outDir: 'dist/ui',\n    emptyOutDir: true,\n    assetsInlineLimit: 0,\n    rollupOptions: { input: path.join(here, 'index.html') },\n  },\n});\n`,
  );

  fs.writeFileSync(
    path.join(pluginDir, 'src/main.tsx'),
    `import '../../../shared/plugin-client/styles.css';\nimport { createProviderWorkbenchApp, type ProviderWorkbenchAdapter } from '../../../shared/provider-kit';\n\nconst adapter: ProviderWorkbenchAdapter = {\n  vendorId: '${id}',\n  presetId: '${slug}',\n  displayName: { zh: '${name}', en: '${name}' },\n  homepageUrl: 'https://${host}',\n  gateway: {\n    managedKey: 'default',\n    urls: { chat: 'https://${host}/v1/chat/completions' },\n    keySlotPrefix: '${slug}_key_',\n  },\n  pillSlotId: 'workspace-pill',\n  billingSlotId: 'billing-hub',\n  settingsSlotId: 'account-settings',\n  capabilities: { auth: 'pkce', workspaces: true, subscription: true, keyManagement: true },\n  async getAuthStatus(client) {\n    const st = await client.auth.status('session');\n    return { signedIn: st.signedIn, phase: st.phase };\n  },\n  async startSignIn(client) {\n    await client.auth.startPkce({\n      slot: 'session',\n      authorizationUrl: 'https://${host}/oauth/authorize',\n      tokenUrl: 'https://${host}/oauth/token',\n    });\n  },\n  async signOut(client) {\n    await client.auth.signOut({ slot: 'session' });\n  },\n};\n\ncreateProviderWorkbenchApp(adapter);\n`,
  );
} else {
  const srcTemplate = path.resolve('templates/starter-custom-panel');
  fs.cpSync(srcTemplate, pluginDir, { recursive: true });
  const mPath = path.join(pluginDir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mPath, 'utf8'));
  m.id = id;
  m.name = { zh: name, en: name };
  fs.writeFileSync(mPath, `${JSON.stringify(m, null, 2)}\n`);
}

console.log(`Initialized plugin at ${pluginDir}`);
