# Nomi Workbench Extensions / 官方工作台扩展仓库

Official workbench extensions for Nomi·诺米 — Spatial Canvas, Artifact Library, and starter templates as `.nomiplugin` packages. Install from **Settings → Plugin Marketplace**.

Nomi 官方工作台扩展：空间画板、产物库与模板，以 `.nomiplugin` 发布；在 **设置 → 插件市场** 安装。

Nomi 的官方与社区工作台扩展插件（`.nomiplugin`）统一仓库，覆盖：

- **空间画板**（`nomi.studio.canvas`）：无限点阵白板、图形绘制、连线、HTML 画框预览、Pin 批注与导出。
- **产物库**（`nomi.artifact-library`）：跨会话文档、画板、幻灯片与生成图片的统一聚合浏览、Markdown 版本对比、引用回注与管理。
- **未来扩展**：视频工作台、PPT 工坊、分镜白板等全部作为独立插件合入 `plugins/<id>/`，无需修改 Nomi 主程序，也无需为每个工作台新建仓库。

## 目录结构

```text
plugins/<plugin-id>/          # 每个工作台扩展一个独立目录
templates/starter-studio/     # 最小 Studio 插件起步模板
shared/plugin-client/         # 零依赖 Host ↔ Plugin MessageChannel Bridge 客户端
scripts/                      # 统一构建、校验、打包与目录索引生成脚本
```

## 本地开发与校验

要求 Node.js >= 22。

```bash
npm install
npm run build:plugins         # 构建全部插件 dist/
npm run validate              # 校验 manifest、权限、单文件内联与体积上限
npm run build:catalog         # 打包 .nomiplugin 并生成 dist/catalog.json
npm run pack -- plugins/nomi.studio.canvas/dist
```

构建完成后，可以在 Nomi 桌面端 **设置 → 插件市场 → 导入本地插件** 选择 `dist/<id>.nomiplugin` 进行实测。

## 自动发布

`main` 分支通过 `.github/workflows/publish-catalog.yml` 自动校验、打包并发布至 GitHub Release `catalog`：

`https://github.com/nomi-agents/nomi-workbench/releases/download/catalog/catalog.json`

## Nomi Ecosystem · 生态仓库

| Repository | Description |
| --- | --- |
| [`nomi-agents/nomi`](https://github.com/nomi-agents/nomi) | Main desktop & mobile app, unified local gateway, Agent Board & Swarm |
| [`nomi-agents/nomi-characters`](https://github.com/nomi-agents/nomi-characters) | Desktop character plugins & templates |
| [`nomi-agents/nomi-themes`](https://github.com/nomi-agents/nomi-themes) | Workbench themes, visual suites & starter templates |
| [`nomi-agents/nomi-plugins`](https://github.com/nomi-agents/nomi-plugins) | Declarative model-provider plugins & starter template |
| [`nomi-agents/nomi-workbench`](https://github.com/nomi-agents/nomi-workbench) | Workbench extensions (Spatial Canvas, Artifact Library, …) (this repo) |

## License

MIT
