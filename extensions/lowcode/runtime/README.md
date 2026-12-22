# 启动应用

安装 Node.js 24 或更高版本。在源码包根目录运行以下命令即可离线构建并启动。服务使用 Node 内置的 SQLite，启动时自动创建数据库。

```sh
npm run build
npm start
```

打开 http://127.0.0.1:3000 。在终端按 Ctrl+C 停止。可复制 `.env.example` 为 `.env` 调整监听地址、端口和数据目录。默认仅本机可访问。此版本没有用户认证，向外提供服务前需在网关配置访问控制及 HTTPS。

## 开发和迁移

- `frontend/webview-ui/src/app.tsx` 是 React 入口，`public` 包含已构建的资源。修改前端源文件后在 `frontend` 目录执行 `npm install` 和 `npm run build`，然后回到根目录启动。仅重新打包前端时需要安装这些构建依赖。
- `openapi.json` 描述数据接口。使用 `GET /api/schema` 查看应用定义，`GET /health` 检查服务和版本。
- `custom/validate.mjs` 在新增、编辑、停用写入之前执行，可用 `node --inspect-brk --enable-source-maps --env-file-if-exists=.env server.mjs` 启动调试。此文件必须同步返回，不要在里面写凭据。
- `npm run plan` 查看本次 SQL 及被阻止的变化。默认数据文件为 `data/app.sqlite`。正式升级前先停服备份，保留原源码，并在副本上检查新版。可选列可自动添加，改名、删列及约束变化需要手动迁移。`schema.sql` 仅用于初始化空库。
- 需要在独立目录演练升级时，先指定一个空的 `DATA_DIR`，在新版源码目录执行 `node server.mjs --upgrade-from /path/to/old/app.sqlite`。命令只读打开旧库，用 SQLite 备份生成新库，在新库内迁移后退出。目标已存在 `app.sqlite` 时会拒绝覆盖。演练不启动服务，正式切换前仍需停止旧库写入并制作最新备份。
- 手工回退先停止新服务，另存当前数据库，再将升级前的数据库与旧版代码配对启动。新版本写入的记录保留在另存的副本中，需按业务规则合并。

## 离线检查自定义校验

在源码包以外创建一个 JSON 文件，按自己应用的表和字段填写传给 `validate` 的完整记录。以下是跟进记录的新增样例。

```json
{
  "tableId": "followups",
  "operation": "create",
  "record": { "customerId": 1, "content": "   ", "owner": null }
}
```

运行 `npm run check:validation -- /path/to/case.json`。更新和停用分别用 `update`、`disable`，同时提供 `previous` 原记录和包含所有字段的 `record`。检查脚本直接调用 `custom/validate.mjs`，不启动 HTTP 服务，也不查询数据库或检查外键。校验模块是本地代码，请先确认其可信。

退出码 0 代表通过，1 代表业务拒绝，2 代表代码异常，3 代表样例读取或格式错误。需要断点时可用 `node --inspect-brk check-validation.mjs /path/to/case.json`。

## 容器

在支持 Docker Compose 的主机执行 `docker compose up -d --build --wait`。端口由 `PORT` 控制，容器内数据放在独立的命名卷。通过 `docker compose logs -f app` 查看日志，使用 `docker compose down` 停止并保留数据卷。
