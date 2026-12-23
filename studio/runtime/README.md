# 启动应用

安装 Node.js 24 或更高版本。在源码包根目录运行以下命令即可离线构建并启动。服务使用 Node 内置的 SQLite，启动时自动创建数据库。

```sh
npm run build
npm start
```

打开 [本机应用](http://127.0.0.1:3000)。在终端按 Ctrl+C 停止。可复制 `.env.example` 为 `.env` 调整 `HOST`、`PORT` 和 `DATA_DIR`。默认仅本机可访问。对外部署前请检查访问权限，并在网关启用 HTTPS。

## 访问权限

先检查 `application.json` 中的 `access`。未配置时应用允许匿名访问，包括数据表的读写接口。纯门户可以只发布网站页面，无须建立业务表。

启用权限后，角色决定可以查看的页面和可以执行的操作。组织限定可为其成员分配的角色，每位成员选择其中一个。**组织不隔离数据行**。授予表的查看权限意味着可以查询整张表的记录和字段。关联选项依赖对应表的查看权限。

`access.publicRoleId` 可以指定一个只读访客角色。该角色有可见页面时，访客打开网站就能浏览公开内容。公开动态区块需要相应表的查看权限，这也会开放该表的列表和详情接口。未公开的页面、链接、数据区块和表单会按当前身份过滤。

### 签发和撤销成员令牌

在应用源码根目录执行命令。确保 `DATA_DIR` 指向实际部署的数据目录，默认是 `data`。服务已启动时可直接执行成员命令。如果需要在首次启动前签发令牌，先用以下命令初始化数据库并退出。

```sh
node --env-file-if-exists=.env server.mjs --migrate
```

从 `access.organizations` 选择一个组织，用该组织的 `id` 和其 `roleIds` 中的一个值替换下面的两个标识。角色名称可在 `access.roles` 中按 `id` 查询。成员名在当前数据库内唯一，可使用中英文字母、数字、下划线和短横线。

```sh
node --env-file-if-exists=.env server.mjs --member 小李 组织ID 角色ID
```

命令只显示一次令牌。通过安全渠道交给成员，在应用登录页填写。数据库保存令牌摘要和角色分配。请勿将令牌放进设计文件、源码、网址或日志。再次为同名成员执行签发命令会替换角色分配和令牌，旧令牌随即失效。撤销成员访问权时执行以下命令。

```sh
node --env-file-if-exists=.env server.mjs --revoke 小李
```

使用 Docker Compose 部署时，在运行中的应用容器里执行 `docker compose exec app node server.mjs --member 小李 组织ID 角色ID` 或 `docker compose exec app node server.mjs --revoke 小李`，以使用容器的数据卷。

### 调用接口

成员请求通过 `Authorization: Bearer <令牌>` 传递身份。先调用 `GET /auth/session`。返回的 `required` 表示是否启用了访问权限，`guest` 表示访客，`member` 显示登录成员的姓名、组织和角色，`grants` 列出页面和操作授权。启用权限且没有访客页面时，匿名请求只得到 `{"required":true}`，需先登录。无效或已撤销的令牌返回 HTTP 401，权限不足返回 HTTP 403。

`GET /api/schema` 和 `GET /forms.json` 分别返回当前身份可见的应用定义与表单布局。`openapi.json` 描述构建时的完整接口清单，适合开发者对接。公开的 `GET /health` 用于检查服务和版本。

## 流程与停用

启用权限后，停用操作须同时具备查看和停用权限，调用 `POST /api/{表标识}/{记录ID}/disable`。启用状态由服务管理，新增和编辑请求中请省略该字段。

配置了 `workflow` 的表还适用以下规则。

- 创建时由服务填写初始状态。通过普通新增、编辑接口提交流程状态会被拒绝。只有初始状态的记录可以编辑或停用。
- 从 `GET /api/schema` 的表定义中读取 `workflow.transitions`。服务按角色返回可执行的操作，再按记录当前状态匹配 `from`。已停用的记录不能流转。
- 使用 `POST /api/{表标识}/{记录ID}/transitions/{操作ID}` 流转，无须请求体。成员需有该表查看权且角色与操作匹配，审批人可以单独获得审批权。重复提交或状态已变化时返回 HTTP 409，请刷新记录。
- 已登录且有该表查看权的成员可调用 `GET /api/{表标识}/{记录ID}/history`。历史按操作时间倒序显示成员、组织、角色、操作和前后状态。访客无法读取历史。每次流转与历史写入在同一事务中完成，校验失败或留痕失败会共同回滚。

## 商品、收藏与订单

配置 `catalog` 的表可用于下单。店员先录入商品，单价以元填写，须大于零且最多两位小数。库存为非负整数。公开商品表的查看权限会开放全表查询，包括已经停用的商品。停用后无法继续下单。

为会员分配商品表的查看和下单权限（`order`）。会员以登录令牌访问自己的收藏和订单。管理订单的权限不包含会员收藏。

`GET /api/{表标识}/favorites` 返回当前会员在该表收藏且仍启用的商品 ID 数组。向同一路径发送 `POST`，提交 `{"productId":1,"favorite":true}` 收藏商品，将 `favorite` 改为 `false` 取消收藏。响应为更新后的 ID 数组。重复提交相同状态不会反转结果。库存为零的商品仍可收藏，收藏不预留库存。轮换令牌保留收藏，撤销成员会同时清除该成员的收藏。

调用 `POST /api/{表标识}/orders` 时，只提交请求标识、商品 ID 和购买数量。以下样例购买两件 ID 为 1 的商品。

```json
{
  "requestId": "a4d42fc3-73b2-4e8f-8ea0-795fd9508ec0",
  "items": [{ "productId": 1, "quantity": 2 }]
}
```

新订单用 `crypto.randomUUID()` 生成请求标识。每种商品只能出现一次，数量须为正整数。服务在同一事务中按库内单价计价、校验库存、扣减库存并保存订单。扣减库存会对每件商品执行 `update` 自定义校验。任一明细失败时整单回滚。返回的 `priceCents` 和 `totalCents` 均以分为单位。下单只记录订单和库存变化，不收款。

首次成功下单返回 HTTP 201。网络中断后请用原请求标识和原明细重试，同一会员在同一商品表会收到原订单和 HTTP 200，不会再次扣库存。用同一标识提交不同明细、购买已停用的商品或库存不足时返回 HTTP 409。

`GET /api/{表标识}/orders` 按订单编号倒序返回本人的订单。具备该表订单管理权限（`manageOrders`）的店员可查看本表全部订单，替会员下单不在此权限内。轮换成员令牌保留原有订单归属。撤销后重新创建同名成员会产生新身份，无法查看原成员的私人订单。

## 开发和迁移

- `frontend/webview-ui/src/app.tsx` 是 React 入口，`public` 包含已构建的资源。修改前端源文件后在 `frontend` 目录执行 `npm install` 和 `npm run build`，然后回到根目录启动。仅重新打包前端时需要安装这些构建依赖。
- `custom/validate.mjs` 在新增、编辑、停用和流转写入之前执行。流转时 `operation` 为 `transition`，同时提供本次操作 `transition`、成员 `member`、原记录 `previous` 和候选记录 `record`。校验函数应同步返回，返回错误消息会拒绝写入。可用 `node --inspect-brk --enable-source-maps --env-file-if-exists=.env server.mjs` 启动调试。不要在此文件中写凭据。
- `npm run plan` 查看本次 SQL 及被阻止的变化。默认数据文件为 `data/app.sqlite`。正式升级前先停服备份，保留原源码，并在副本上检查新版。可选列可自动添加，改名、删列及约束变化需要手动迁移。`schema.sql` 仅用于初始化空库。
- 加入流程时，迁移会把状态为 `NULL` 的旧记录设置为初始状态。已有记录的状态若不在新版流程内，升级将停止，需先迁移这些状态。数据库备份包含成员分配、令牌摘要与流转历史，请限制访问。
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

运行 `npm run check:validation -- /path/to/case.json`。离线检查支持新增、更新和停用样例。更新和停用分别用 `update`、`disable`，同时提供 `previous` 原记录和包含所有字段的 `record`。检查脚本直接调用 `custom/validate.mjs`，不启动 HTTP 服务，也不查询数据库或检查外键。校验模块是本地代码，请先确认其可信。

退出码 0 代表通过，1 代表业务拒绝，2 代表代码异常，3 代表样例读取或格式错误。需要断点时可用 `node --inspect-brk check-validation.mjs /path/to/case.json`。

## 容器

在支持 Docker Compose 的主机执行 `docker compose up -d --build --wait`。端口由 `PORT` 控制，容器内数据放在独立的命名卷。通过 `docker compose logs -f app` 查看日志，使用 `docker compose down` 停止并保留数据卷。
