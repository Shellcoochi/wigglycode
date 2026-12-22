# T03　客户跟进应用的首版技术选择

本次用同一条业务请求比较方案。输入客户编号 `C001` 和名称「春风商贸」，提交后应能查到该客户。同编号再次提交应被拒绝。关闭数据库后重新打开，增加可空的「客户来源」，旧客户仍应可查。

## 复现

使用仓库 [.nvmrc](../../.nvmrc) 指定的 Node.js 24.18.0，复用 [extensions 的 esbuild](../package.json) 和 [lowcode 的 React 依赖](package.json)。按[仓库规范](../../.github/copilot-instructions.md)通过扩展编译检查后，在仓库根目录运行以下命令。

```sh
node --test extensions/lowcode/test/customer.test.mjs
```

[样例](test/customer.test.mjs)把[客户表单](test/customer-page.mjs)打包到系统临时目录。测试在本机回环地址使用动态端口，分别连接内存库和文件库，结束时关闭服务和连接并移除临时目录。调试时可在 `insert.run` 和 `list.all` 下断点，使用 `node --inspect-brk extensions/lowcode/test/customer.test.mjs` 启动。

| 检查点 | 内存 SQLite 的预期结果 | 文件 SQLite 的预期结果 |
| --- | --- | --- |
| POST 新增后重定向到 GET 查询 | 200，列表出现 C001 和原名称 | 相同 |
| 再次提交同一编号、不同名称 | 409 | 409 |
| 关闭连接后重开 | 原表消失 | 表和原记录保留，增加 `source` 列后旧值为 `NULL` |

## 选择依据和适用范围

| 环节 | 首版选择 | 对照方案与取舍 |
| --- | --- | --- |
| 页面 | React 19、TypeScript、esbuild，直接复用 [TextInput](webview-ui/src/components/web-designer/material/text-input/text-input.tsx) 和 [Button](webview-ui/src/components/web-designer/material/button/button.tsx) | 纯 HTML 表单也能提交，但需另行维护物料的属性映射。样例用 React 输出静态 HTML，验证表单属性和查询结果。可交互页面、样式及[绑定规则](webview-ui/src/components/web-designer/renderer/index.tsx)的一致性留给 T14。 |
| 后端 | Node.js 24 独立进程，样例用 `node:http` 处理请求 | 在扩展宿主中执行也能服务预览，但用户关闭 IDE 后服务会退出。独立进程可直接调试，生成项目无需导入 `vscode`。后续路由和校验框架留给 T12 评估。 |
| 数据 | 单实例使用 [node:sqlite](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html) 文件库，以主键约束裁决重复编号 | 内存库适合临时测试。同步访问会占用 Node 事件循环，[SQLite 只允许单个并发写入者](https://www.sqlite.org/whentouse.html)。需要多个服务实例并发写入时应重测 PostgreSQL。T11 另验增量迁移和外键。 |
| AI 编辑 | 先用用户指定的地址、模型和 API Key 验证 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 协议，密钥由扩展的 [SecretStorage](../../src/vscode-dts/vscode.d.ts#L8637) 管理 | [宿主模型接口](../../src/vs/workbench/api/common/extHost.api.impl.ts#L1800)可复用已注册的提供商，但 [selectChatModels 允许返回空列表](../../src/vscode-dts/vscode.d.ts#L20766)。[页面 AI 客户端](src/pageAI.ts)支持选择宿主模型。模型只提交结构化页面操作，扩展校验后交给用户确认。生成的应用执行客户增查无需开发用密钥。 |
| 部署 | 预配置的单台 Linux 主机，使用 [Docker Compose](https://docs.docker.com/compose/how-tos/production/) 启动独立应用，将数据库目录挂到[持久卷](https://docs.docker.com/engine/storage/volumes/) | 本机 Node 进程可验证请求，无法证明远端可访问。T22–T24 需检查目标连接、端口和挂载，部署导出版本，关闭 IDE 后从外部增查客户，再升级验证旧数据。 |

**验证边界**　样例通过 HTTP 客户端提交表单，使用真实 React 物料与 SQLite。它依赖本仓库的构建工具。浏览器交互、在干净环境构建导出包、真实模型请求、远端部署和备份恢复分别验收。选型针对首版单实例样例，工程文件无需记录这些技术实现。
