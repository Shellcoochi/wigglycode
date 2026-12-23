# WigglyCode

WigglyCode 是一款可视化开发平台。从空白页面、数据表或一段需求开始，在同一工程中设计界面、数据、业务逻辑和权限。可以直接拖放编辑、用 AI 生成可修改的设计，也可以编写代码扩展，最终交付可独立运行的前后端应用。

[使用指南](studio/README.md) · [产品与能力边界](studio/PRODUCT.md) · [开发说明](LOWCODE_DEVELOPMENT_README.md) · [验收清单](WIGGLYCODE_TASKS.md)

## 本地开发

选用 [.nvmrc](.nvmrc) 指定的 Node.js 版本。在仓库根目录执行以下命令。

```sh
cd studio
npm ci
npm start
```

桌面客户端使用 Electron。再次启动会聚焦当前窗口。浏览模板、编辑和交互预览都不占用服务端口。需要执行自定义校验或读写开发库时，进入「发布」并选择「运行应用」。

## 构建和检查

在 `studio/` 下执行。

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 检查主进程、预加载脚本、业务模型和界面 |
| `npm run build` | 生成 `dist/`、运行时资源和单文件工作台 `webview-dist/studio.html` |
| `npm run test:offline` | 构建并运行离线测试。无需启动桌面窗口或监听端口 |
| `npm test` | 完整集成测试，包含临时 HTTP 服务、部署和回滚 |
| `npm run package` | 在 `release/` 生成当前平台的桌面应用，附带 Node.js 和运行时资源 |

打包使用本机平台的官方 Node.js 发行版。使用其他安装方式时，可通过 `NODE_LICENSE_FILE` 指定随二进制分发的许可文件。可通过 `ELECTRON_ZIP_DIR` 指向已校验的 Electron 官方压缩包目录。macOS 开发包仅做本地签名，未做开发者分发签名或公证。

## 交付给使用者

单文件工作台支持本地设计包和交互预览。需要模型连接、工程管理、调试、导出完整源码或部署时，使用桌面客户端。生成程序包含 React 前端、Node.js 后端和 SQLite 数据库脚本，解压后按包内 [运行说明](studio/runtime/README.md) 操作。生成程序不依赖设计器。

**业务系统首次发布前请配置访问控制。** 未启用时允许匿名读写与导出。启用后可分别配置网站页面、管理入口、表操作、字段读写和记录范围。参见[角色和操作](studio/README.md#角色和操作)。
