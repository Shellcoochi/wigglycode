# 启动应用

安装 Node.js 24 或更高版本。在源码包根目录运行以下命令即可离线构建并启动。服务使用 Node 内置的 SQLite，启动时自动创建数据库。

```sh
npm run build
npm start
```

打开 [本机应用](http://127.0.0.1:3000)。在终端按 Ctrl+C 停止。可复制 `.env.example` 为 `.env` 调整 `HOST`、`PORT` 和 `DATA_DIR`。默认仅本机可访问。对外部署前请检查访问权限，并在网关启用 HTTPS。

## 访问权限

先检查 `application.json` 中的 `access`。**未配置时，任何能访问服务的人都可以匿名读写和导出数据。** 纯门户可以只发布网站页面，无须建立业务表。

启用权限后，每位成员属于一个组织，使用该组织 `roleIds` 允许的一个角色。角色的 `grants` 分别控制网站页面和数据表。部署前逐项核对页面入口、表操作、记录范围和字段读写权限。

### 页面入口与数据权限

| 要让用户执行的操作 | 角色所需授权 |
| --- | --- |
| 进入网站页面 | 以网站页面的 `meta.id` 为 `pageId`，授予 `view` |
| 在网站展示列表、卡片、详情或统计 | 除网站页面外，对 `table:{表标识}` 授予 `view` |
| 进入数据表管理页 | 对该表授予 `view` 和 `open` |
| 调用新增、编辑、停用、导出接口 | 在表的 `view` 基础上分别授予 `create`、`update`、`disable`、`export` |

网页地址使用 `#/{路径}`。网站页面默认使用 `meta.id`，管理页默认使用 `table:{表标识}`。例如，商城首页为 `#/store`，商品管理页为 `#/table:products`。配置自定义路径后，分别使用网站页面的 `meta.path` 和管理页的 `path`。改路径不会改变授权标识。隐藏导航项后，有权访问的用户仍能通过链接进入。

`access.publicRoleId` 可以指定一个只读访客角色。该角色仅可授予 `view`，记录范围只能是 `all`。以下是商城示例的访客授权，允许浏览首页和商品，排除了进价字段 `cost`。

```json
[
  { "pageId": "store", "actions": ["view"] },
  {
    "pageId": "table:products",
    "actions": ["view"],
    "readFields": ["name", "price", "stock", "category", "description", "active"]
  }
]
```

即使页面只展示几件商品，访客也可以直接请求列表、详情和统计。**隐藏某一列、关闭管理入口或禁止导出，都不能阻止用户读取已经授权的数据。**

### 记录归属与字段

每张表的授权可以单独指定 `scope`。仅建立组织层级不会自动限制记录范围。

| `scope` | 当前成员可以访问的记录 |
| --- | --- |
| `all` 或省略 | 全部记录，包括没有归属的历史数据 |
| `own` | 本人创建的记录 |
| `organization` | 创建时归属于成员当前组织的记录 |
| `subtree` | 创建时归属于成员当前组织或其任意下级组织的记录，层级由 `parentId` 确定 |

启用权限后，服务在新增时记录创建成员和当时的组织。编辑、流转或成员调岗不会改写原归属。例如，小李从北区调到南区后，按本人范围仍能查看自己创建的记录，按组织范围看到南区记录。原有的北区记录仍归北区。升级时不会推断历史记录的归属。

- `readFields` 列出可读业务字段。省略时全部可读，传入 `[]` 时只返回系统字段 `id` 和 `createdAt`。这两个系统字段始终可读，不写入字段清单。
- `writeFields` 只能包含已授权读取的可编辑字段。省略时允许填写全部可读的可编辑字段，传入 `[]` 时不能写入业务字段。还需要相应的新增或编辑权限。允许新增时，所有需要用户填写的必填字段都须可写。
- 可读的关联字段要求目标表也有 `view`。目标记录超出当前范围时，关联值返回 `null`，即使该字段必填。筛选和搜索也看不到原编号。提交不可见的目标编号会收到 HTTP 400。只修改其他字段时，请在 `PATCH` 中省略未变更的关联字段。

### 签发和撤销成员令牌

在应用源码根目录执行命令。确保 `DATA_DIR` 指向实际部署的数据目录，默认是 `data`。服务已启动时可直接执行成员命令。如果需要在首次启动前签发令牌，先用以下命令初始化数据库并退出。

```sh
node --env-file-if-exists=.env server.mjs --migrate
```

从 `access.organizations` 选择一个组织，用该组织的 `id` 和其 `roleIds` 中的一个值替换下面的两个标识。角色名称可在 `access.roles` 中按 `id` 查询。成员名在当前数据库内唯一，可使用中英文字母、数字、下划线和短横线。

```sh
node --env-file-if-exists=.env server.mjs --member 小李 组织ID 角色ID
```

命令只显示一次令牌。通过安全渠道交给成员，在应用登录页填写。数据库保存令牌摘要和角色分配。请勿将令牌放进设计文件、源码、网址或日志。再次为现有成员签发令牌会更新组织、角色和令牌，保留成员身份，旧令牌随即失效。撤销后再用同名签发会创建新身份，无法按 `own` 访问原成员的记录。撤销成员访问权时执行以下命令。

```sh
node --env-file-if-exists=.env server.mjs --revoke 小李
```

使用 Docker Compose 部署时，在运行中的应用容器里执行 `docker compose exec app node server.mjs --member 小李 组织ID 角色ID` 或 `docker compose exec app node server.mjs --revoke 小李`，以使用容器的数据卷。

## 调用接口

成员请求通过 `Authorization: Bearer <令牌>` 传递身份。先调用 `GET /auth/session`。返回的 `required` 表示是否启用了访问权限，`guest` 表示访客，`member` 显示登录成员的姓名、组织和角色，`grants` 列出当前授权。启用权限且没有可用的访客授权时，匿名请求只得到 `{"required":true}`，需先登录。无效或已撤销的令牌返回 HTTP 401，不会自动切换到访客身份。

启用权限时，`GET /api/schema` 只返回当前身份可见的页面、表、字段和流转操作。表的页面绑定也用于网站卡片和弹窗，打开管理页另需 `open`。`GET /forms.json` 只返回可新增或编辑的表单，输入项按写权限筛选。`GET /health` 公开提供服务状态和版本。

源码包内的 `openapi.json` 是完整接口清单。请通过 `server.mjs` 提供应用服务。直接静态发布源码目录或 `public/forms.json` 会暴露未经授权筛选的定义。

### 查询、统计和导出

以下为商城示例。对接其他应用时，请将 `products` 和字段名替换为应用中的实际标识。

| 请求 | 结果 |
| --- | --- |
| `GET /api/products?active=true&$select=name,price` | 按 ID 降序返回已启用的商品，仅含名称、单价和系统字段 |
| `GET /api/products/1?$select=name` | 返回编号为 1 的商品名称和系统字段 |
| `GET /api/products/count?active=true` | 返回符合条件的可见记录数，例如 `{"count":3}` |
| `GET /api/products/export?active=true&$select=name,price` | 返回与以上列表相同的 JSON 数组，启用权限时另需 `export` |

列表、统计和导出可用 `字段标识=值` 精确匹配，或用 `q` 在全部可读字段中搜索文字。多个条件须同时满足。`$select` 仅用于列表、详情和导出，省略时返回全部可读字段。该参数只允许出现一次，字段用逗号分隔，不能重复或留空。它只影响返回内容，不限制搜索字段。

管理页的「导出数据」会按已应用的查询条件下载 JSON 文件，包含全部可读字段，即使其中部分没有显示在列表中。只需要部分字段时，请用导出接口指定 `$select`。

### 新增与编辑

`POST /api/{表标识}` 新增记录，成功返回 HTTP 201。`PATCH /api/{表标识}/{记录ID}` 只提交要修改的字段，成功返回 HTTP 200。请求体为单个 JSON 对象，请设置 `Content-Type: application/json`。将可空字段改为 `null` 可清除原值。写入成功后，服务仅返回该成员可读的字段。

字段名或参数格式错误通常返回 HTTP 400。未获授权的操作、筛选、字段选择或写入返回 HTTP 403。读取或修改单条记录时，记录不存在和超出数据范围均返回 HTTP 404。

## 分组统计与明细

列表和导出可传 `$limit`（1 至 200）、`$before`（上一页最后一条记录的 ID）按 ID 倒序翻页。用 `$null=字段名` 筛选空值。关联目标不在权限范围内时，其 ID 会先隐藏再参与查询。

销售看板请求 `GET /api/orders/aggregate?$group=stage&$op=sum&$field=amount`，只返回每组的 `key`、`count` 和 `value`。第二层改为 `$group=owner` 并带上已选阶段。最后访问列表接口，传入阶段、负责人及 `$select` 读取明细。分组、统计和明细均使用当前角色的数据范围和字段权限。记录数用 `count`，不传 `$field`，数字字段支持 `sum`、`avg`、`min` 和 `max`。每次最多 200 组，分组值不超过 1024 字节，超过上限会返回 HTTP 422。

## 内容版本与发布

配置 `publication` 的表在新增或修改时生成草稿。编辑只能处理本人记录，审核人按组织和授权范围办理。其他成员及匿名访客读取已生效的最新公开快照。编辑和审核人可用 `$live=1` 查询读者视图。后台列表用 `$select=title,$status&$status=pending` 获取待审核文章。普通读者无权查询工作稿状态。

- 通过 `GET /api/articles/1/versions` 获取最新工作稿、版本列表和当前权限，指定 `?version=1` 查阅历史内容。修改文章时在 PATCH 正文中携带打开时的版本号，例如 `{"$version":1,"title":"改稿"}`。版本过期或处于待审状态时返回 HTTP 409。
- 向同一版本接口 POST `{"action":"submit","version":2}` 送审，`cancel` 撤回审核。审核人可以 `reject` 并附 `reason` 退回，或用 `approve` 发布。附加未来的 `publishAt`（Unix 毫秒）即可定时发布，按服务端读取时间判断生效，无需定时进程。
- `unpublish` 会一并撤下已发布内容和定时计划，防止旧版重新公开。移除内容发布保护以及为存量数据补作者和版本，均需先手动迁移。

## 文件同步

已配置 `sources` 的普通表可用 `POST /api/{表标识}/sync` 同步。登录成员须有管理页、查看、新增、编辑及全部映射字段的读写权限。前端解析 UTF-8 CSV 或 JSON 文件，仅发送映射列。以下为客户数据示例。

```json
{"sourceId":"branches","requestId":"store-2027-01-07","rows":[{"编号":"A01","名称":"山岚","电话":"010"}]}
```

最多 1000 条，请求体不超过 1 MiB。按唯一键新增或更新，未变记录跳过。传输重试保留原请求 ID，复用 ID 且内容变化会返回 HTTP 409。HTTP 200 的回执如含 `failure`，表示整批已回滚，`row` 是从 1 开始的数据行序号。修正后生成新请求 ID，附 `retryOf` 指向原失败批次。GET 同一路径查看当前成员在有效映射下的最近 20 批记录。审计表只记录映射、批次摘要和执行结果，不保存原文件。

## 表单回填与跨表校验

表的 `form.lookups` 按唯一文本、唯一数字或关联记录 ID 查询另一张表。调用人只能匹配其可见范围内的记录。使用工号查询名册时，工号只用于查找部门和人数上限，不能证明当前成员的身份。

新增、修改参与规则的字段、从初始状态提交流程时，服务会在写入事务中查询来源表，重新计算回填值并执行比较。请求中请省略自动回填的字段。未匹配到可用记录或比较失败时返回 HTTP 422。单独修改与规则无关的字段会保留原回填值。

## 流程与停用

启用权限后，停用操作须同时具备查看和停用权限，且启用状态字段可读。调用 `POST /api/{表标识}/{记录ID}/disable` 停用范围内的记录。启用状态由服务管理，新增和编辑请求中请省略该字段。

配置了 `workflow` 的表还适用以下规则。

- 创建时由服务填写初始状态。普通新增、编辑不能直接写入状态和 `workflow.nodeOnly` 指定的流程字段。只有初始状态的记录可以编辑或停用。
- 从 `GET /api/schema` 读取本角色的操作定义。打开某条记录后请求 `GET /api/{表标识}/{记录ID}/actions`，返回当前可办的操作 ID 数组。服务器会核对记录范围、状态、角色和处理人限制。已停用或已办结时返回空数组。
- 使用 `POST /api/{表标识}/{记录ID}/transitions/{操作ID}` 办理。没有输入时可以省略请求体。分配场地时提交 `{"fields":{"room":"三楼会议室"}}`。只能写入操作允许且角色可读写的字段，写入后的记录须满足该操作的必填约束。办理权限不会授予普通编辑权限。
- 办理与查看历史都要求成员已登录，且能读取记录和流程状态。记录超出范围时返回 HTTP 404，处理人不符或字段越权时返回 HTTP 403，当前状态不允许该操作时返回 HTTP 409。
- `GET /api/{表标识}/{记录ID}/history` 按操作时间倒序显示成员、组织、角色、操作和前后状态。`changes` 只包含当前角色可读的非关联字段的变更值。节点填值、状态变化与历史写入在同一事务中完成，任一步失败都会回滚。

## 商品、收藏与订单

配置 `catalog` 的表可用于下单。店员先录入商品，单价以元填写，须大于零且最多两位小数。库存为非负整数。停用商品会将其移出商城展示和收藏列表，并阻止新下单和新收藏。授予访客商品表的查看权限后，访客仍可通过接口查询已停用商品的可读字段。

为会员分配商品表的查看和下单权限（`order`）。为店员分配查看和管理订单权限（`manageOrders`）。两种角色都需要读取商品名称、单价、库存和已配置的启用状态。仅有管理订单权限的店员不能下单或访问会员收藏。

`GET /api/{表标识}/favorites` 返回当前会员收藏的商品 ID 数组，仅含仍可见且启用的商品。向同一路径发送 `POST`，提交 `{"productId":1,"favorite":true}` 收藏商品，将 `favorite` 改为 `false` 取消收藏。响应为更新后的 ID 数组。重复提交相同状态不会反转结果。库存为零的商品仍可收藏，收藏不预留库存。轮换令牌保留收藏，撤销成员会同时清除该成员的收藏。

调用 `POST /api/{表标识}/orders` 时，只提交请求标识、商品 ID 和购买数量。以下样例购买两件 ID 为 1 的商品。

```json
{
  "requestId": "a4d42fc3-73b2-4e8f-8ea0-795fd9508ec0",
  "items": [{ "productId": 1, "quantity": 2 }]
}
```

新订单用 `crypto.randomUUID()` 生成请求标识。每种商品只能出现一次，数量须为正整数。服务在同一事务中按库内单价计价、校验库存、扣减库存并保存订单。扣减库存会对每件商品执行 `update` 自定义校验。任一明细失败时整单回滚。返回的 `priceCents` 和 `totalCents` 均以分为单位。下单只记录订单和库存变化，不收款。

首次成功下单返回 HTTP 201。网络中断后请用原请求标识和原明细重试，同一会员在同一商品表会收到原订单和 HTTP 200，不会再次扣库存。下单和重试时若有商品超出当前数据范围，返回 HTTP 404。用同一标识提交不同明细、购买已停用的商品或库存不足时返回 HTTP 409。

`GET /api/{表标识}/orders` 按订单编号倒序返回订单。会员可查看本人订单，具备该表订单管理权限的店员还能查看其他会员的订单。两者都只会收到所有商品均在当前数据范围内的订单。任一商品超出范围时，服务会隐藏整笔订单。轮换成员令牌会保留订单归属。

### 收款、发货和退款

`manageOrders` 允许查看授权范围内的整单及流水。另授予 `fulfill` 后，店员可调用 `POST /api/products/orders/1/fulfill`。下单时已扣库存，以下操作仅登记已完成的线下业务。

| 操作 | JSON 请求体 |
| --- | --- |
| 确认足额收款 | `{"action":"pay","reference":"P101","amountCents":1350}` |
| 收款后登记发货 | `{"action":"ship","reference":"SF-123"}` |
| 取消未付款订单 | `{"action":"cancel"}` |
| 登记已完成的全额退款 | `{"action":"refund","reference":"R101","amountCents":1350}` |

如需接入服务端收款适配器，在部署环境单独设置 `WIGGLY_PAYMENT_TOKEN`，格式为 `pay.` 后接至少 32 个随机的 Base64URL 字符。使用 HTTPS，在 `Authorization: Bearer <回调凭据>` 中传入。适配器负责核验支付平台通知后向 `POST /api/products/orders/1/payment` 提交 `{"reference":"P101","amountCents":1350}`。未配置时返回 HTTP 503。不要在前端、设计包或版本库保存该凭据。

收退款金额为整数分，须与订单总额相同。同一来源对同一笔业务的原样重试返回首次结果，跨订单复用流水、金额不符或状态冲突返回 HTTP 409。发货后须实际收回全部商品才能登记退款。退款和取消会整单回库。系统不执行资金划转，也不通知物流公司。

## 开发和迁移

- `frontend/webview-ui/src/app.tsx` 是 React 入口，`public` 包含已构建的资源。修改前端源文件后在 `frontend` 目录执行 `npm install` 和 `npm run build`，然后回到根目录启动。仅重新打包前端时需要安装这些构建依赖。
- `custom/validate.mjs` 在新增、编辑、停用和流转写入之前执行。流转时 `operation` 为 `transition`，同时提供本次操作 `transition`、成员 `member`、原记录 `previous` 和候选记录 `record`。校验函数应同步返回。服务端校验可读取完整记录，返回的错误消息会直接交给调用者并拒绝写入（HTTP 422），请勿在消息中拼接受限字段值。可用 `node --inspect-brk --enable-source-maps --env-file-if-exists=.env server.mjs` 启动调试。不要在此文件中写凭据。
- `npm run plan` 查看本次 SQL 及被阻止的变化。默认数据文件为 `data/app.sqlite`。正式升级前先停服备份，保留原源码，并在副本上检查新版。可选列可自动添加，改名、删列及约束变化需要手动迁移。`schema.sql` 仅用于初始化空库。
- 启用权限时，迁移会创建记录归属表 `_wiggly_ownership`。升级前已有且没有归属的记录仅在 `all` 范围内可见。切换前请用实际角色核对记录数和可读字段。
- 加入流程时，迁移会把状态为 `NULL` 的旧记录设置为初始状态。已有记录的状态若不在新版流程内，升级将停止，需先迁移这些状态。首次流转时绑定流程版本。存在办理中记录时，先按原流程办结或显式迁移实例，再更改流程定义。自动迁移不会重新打开已办结的记录。数据库备份包含成员分配、令牌摘要、记录归属与流转历史，请限制访问。
- 需要在独立目录演练升级时，先指定一个空的 `DATA_DIR`，在新版源码目录执行 `node server.mjs --upgrade-from /path/to/old/app.sqlite`。命令只读打开旧库，用 SQLite 备份生成新库，在新库内迁移后退出。目标已存在 `app.sqlite` 时会拒绝覆盖。演练不启动服务，正式切换前仍需停止旧库写入并制作最新备份。
- 手工回退先停止新服务，另存当前数据库，再将升级前的数据库与旧版代码配对启动。新版本写入的记录保留在另存的副本中，需按业务规则合并。

## 复用业务函数

`custom/business.mts` 是服务端 TypeScript 模块。在模块末尾把同一个函数注册给多张表。以下示例适用于客户管理工程。

```ts
const checkLength: Check = value => {
	if (typeof value === 'string' && value.trim().length > 80) { return '请将名称缩短到 80 字以内'; }
	return undefined;
};
rules.push({ tableId: 'customers', fieldId: 'name', check: checkLength });
rules.push({ tableId: 'followups', fieldId: 'owner', check: checkLength });
```

每条规则使用表和字段的标识。服务启动时检查所有绑定，改名或删除字段后要同步修改手写规则。写入时按注册顺序执行当前表的规则，再执行 `custom/validate.mjs` 中的 `validate`。任何一项返回错误字符串都会中止写入并回滚事务。函数须同步完成，不得返回 Promise。错误文案直接对调用者可见。

函数的第一个参数是当前字段写入前的候选值。第二个参数 `change` 包含表、操作、完整候选记录和更新前记录。可用 `change.operation === 'transition'` 判断流程操作，读取 `change.transition.id` 和 `change.member.role`。文件同步、订单扣减及退款回库也会触发对应表的写入校验。

只使用 Node.js 24 支持的可擦除类型语法。构建检查语法，不执行手写模块，不进行静态类型推断。需要完整类型检查时可在装有 TypeScript 6 的环境运行 `tsc --ignoreConfig --noEmit --strict --target es2024 --module nodenext --erasableSyntaxOnly custom/business.mts`。工程只交付这两个手写模块，请保持它们自包含。运行和调试会执行本地代码，仅使用可信工程。

## 离线检查自定义校验

在源码包以外创建一个 JSON 文件，按自己应用的表和字段填写传给 `validate` 的完整记录。以下是跟进记录的新增样例。

```json
{
  "tableId": "followups",
  "operation": "create",
  "record": { "customerId": 1, "content": "   ", "owner": null }
}
```

运行 `npm run check:validation -- /path/to/case.json`。更新、停用和流程操作分别用 `update`、`disable`、`transition`，同时提供 `previous` 原记录和包含所有字段的 `record`。流程样例还要提供 `transition`（id、name、from、to、roleId）和 `member`（name、organization、role）。检查脚本执行上述两个模块，不启动 HTTP 服务，也不查询数据库或检查外键及成员权限。

退出码 0 代表通过，1 代表业务拒绝，2 代表代码异常，3 代表样例读取或格式错误。需要断点时可用 `node --inspect-brk check-validation.mjs /path/to/case.json`。

## 容器

在支持 Docker Compose 的主机执行 `docker compose up -d --build --wait`。端口由 `PORT` 控制，容器内数据放在独立的命名卷。通过 `docker compose logs -f app` 查看日志，使用 `docker compose down` 停止并保留数据卷。
