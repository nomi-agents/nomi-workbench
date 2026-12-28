# Contributing to Nomi Workbench Extensions

1. 新增工作台扩展时，在 `plugins/<plugin-id>/` 下创建独立目录（可参考 `templates/starter-studio/`），**不要修改其他插件目录**，也不要提交 `dist/` 或 `*.nomiplugin`。
2. `manifest.json` 必须包含 `schemaVersion: 1`、唯一 `id`（`^[a-z0-9][a-z0-9._-]{1,63}$`）、语义化 `version`、中英 `name`、合法 `permissions` 与 `contributes`。
3. 沙箱 iframe 的 `ui/index.html` 必须单文件内联 JS/CSS（不得引用外链 `./assets/...`），网络请求受宿主 CSP `connect-src 'none'` 隔离，所有宿主能力经 `@nomi-ai/plugin-sdk/client` 调用。
4. 本地验证通过后再提 PR：

```bash
npm run build:plugins
npm run validate
npm run build:catalog
```
