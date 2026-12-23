# WigglyCode 工程导航

[构建命令](README.md) · [架构与设计决定](studio/TECHNOLOGY.md) · [业务能力](studio/PRODUCT.md)

独立工程在 `studio/`。该目录包含自己的依赖清单、锁文件、编译配置、图标和许可。应用从同一个窗口打开项目和模板。桌面主进程拥有本地资源，界面可独立在浏览器中使用。

| 需要做的事 | 入口 |
| --- | --- |
| 修改启动、文件选择、窗口生命周期 | [desktop.ts](studio/src/desktop.ts) |
| 增加桌面接口 | [protocol.ts](studio/src/protocol.ts)、[preload.ts](studio/src/preload.ts)、[studio.ts](studio/src/studio.ts) |
| 更新工程快照、保存和冲突处理 | [workspace.ts](studio/src/workspace.ts)、[applicationProject.ts](studio/src/applicationProject.ts)、[projectFiles.ts](studio/src/projectFiles.ts) |
| 修改工作台界面 | [studio.tsx](studio/webview-ui/src/studio.tsx)、[PageWorkspace.tsx](studio/webview-ui/src/studio/PageWorkspace.tsx) |
| 修改表单设计器或应用预览 | [表单编辑器](studio/webview-ui/src/index.tsx)、[共享画布](studio/webview-ui/src/studio/Canvas.tsx)、[应用视图](studio/webview-ui/src/ApplicationView.tsx) |
| 从表单建表和配置回填 | [建表向导](studio/webview-ui/src/studio/FormBuilder.tsx)、[事件编辑](studio/webview-ui/src/studio/FormEvents.tsx)、[事件约束](studio/src/formEvents.ts)、[运行表单](studio/webview-ui/src/RecordForm.tsx) |
| 配置节点和检查流转 | [流程编辑](studio/webview-ui/src/studio/Workflow.tsx)、[流转事务](studio/runtime/database.mjs)、[场地申请回归](studio/test/venueFlow.test.mjs) |
| 配置稿件发布和读者视图 | [角色约束](studio/src/publication.ts)、[版本面板](studio/webview-ui/src/PublicationPanel.tsx)、[版本事务](studio/runtime/publication.mjs) |
| 配置分组统计和下钻 | [图表模型](studio/src/dashboard.ts)、[图表与明细](studio/webview-ui/src/DashboardChart.tsx)、[权限回归](studio/test/dashboard.test.mjs) |
| 修改收款和订单履约 | [订单操作](studio/webview-ui/src/Shop.tsx)、[订单事务](studio/runtime/database.mjs)、[回调与退款回归](studio/test/fulfillment.test.mjs) |
| 配置文件同步和批次重跑 | [列映射](studio/webview-ui/src/studio/SyncSources.tsx)、[文件解析](studio/src/syncFiles.ts)、[批次事务](studio/runtime/sync.mjs) |
| 跨工程组件更新 | [组件包](studio/src/componentLibrary.ts)、[主组件与实例](studio/src/sharedComponents.ts)、[导入预审](studio/webview-ui/src/studio/ComponentLibrary.tsx) |
| 限制 AI 编辑和审查草稿 | [编辑范围](studio/src/designScope.ts)、[设计操作](studio/src/designEdits.ts)、[放置约束](studio/src/placement.ts)、[差异视图](studio/webview-ui/src/studio/AI.tsx) |
| 增加校验与设计操作 | [模型](studio/src/application.ts)、[表单](studio/src/forms.ts)、[组织角色](studio/src/access.ts)、[流程](studio/src/workflow.ts) |
| 配置和调用模型 | [密钥存储](studio/src/modelSettings.ts)、[传输](studio/src/modelRequest.ts)、[方案](studio/src/applicationAI.ts)、[离线校验](studio/src/checkApplication.ts) |
| 扩展代码模式 | [代码面板](studio/webview-ui/src/studio/CodePanel.tsx)、[文件与 Git 读取](studio/src/sourceEditor.ts)、[业务函数](studio/runtime/business.mts)、[校验样例](studio/src/validationRunner.ts) |
| 核对版本切换和恢复 | [状态与记录](studio/src/deploymentStatus.ts)、[本机](studio/src/delivery.ts)、[远端](studio/runtime/remote.py)、[恢复回归](studio/test/releaseUpgrade.test.mjs) |
| 修改构建、部署和独立服务 | [generation.ts](studio/src/generation.ts)、[publish.ts](studio/src/publish.ts)、[运行模板](studio/runtime/) |

## 变更验收

- 修改设计模型时，同步检查数据校验、模板、运行时、导出、接口说明及 AI 操作白名单。
- 在同一组应用设计上比较画布与运行时。模板数据仅在内存中存在，数据库写入和权限校验以生成程序为准。
- 主进程、预加载脚本及 React 的发行文件由 [桌面集成测试](studio/test/desktop.test.mjs) 串联。测试使用模拟文件选择器和窗口，不能覆盖真实系统密钥库、授权提示和签名。
- 运行 [离线套件](studio/scripts/offline.mjs) 可检查工程快照、命令交互、设计器、导出和内存数据库。真实部署、调试器和模型验收需要各自的目标环境。
