# EstatePro 业务版逐页差异记录

[原站预览](https://www.bootstrapmb.com/item/16735/preview) · [操作及数据库验证](DESIGN_REVIEW_16735.md#业务版验证)

使用工作台导出的业务版设计包，在 390 和 1440 两个逻辑宽度下，以 ApplicationView 设计模式生成静态 DOM。79 个不同页面均有正文。该检查不计算浏览器实际尺寸、溢出、颜色或交互结果。首页沿用单独的原站基线，另外 78 页使用之前采集的原站页面标题、首张表头或表单标签、动作文本匹配，各对应不同原站路径。

- “未匹配”表示在桌面正文文本中未找到的原站标签数 / 参与比对的标签数。无可比较标签记为 —。弹窗未展开、译名不同、图标按钮和异步内容都可能造成误差。0 也不能证明交互或视觉一致。
- “角色”按已保存的网站页面授权列出。无授权页面只能在工作台以全部操作检查，未对三种业务角色开放。该列不代表写操作授权。
- 表格按设计器顺序排列。操作一栏记录本轮界面实测和功能差距。未实操的页面只列出原站抽查入口中未在正文找到的同名控件，便于后续人工核对。已有的逐页操作记录保留在主日志中。

| # | 页面 | 数据源 | 角色 | 未匹配 | 操作与差距 |
|---|---|---|---|---|---|
| 1 | Dashboard | 本地展示 | — | — | 原站首页有单独的视觉基线。当前图表仍使用样例，未接业务聚合 |
| 2 | Calendar | 本地展示 | — | — | 仅静态检查，待核对 Schedule viewing |
| 3 | Documents | 本地展示 | — | 0/7 | 仅静态检查，待核对 Upload document |
| 4 | Properties / All Properties | Properties | 运营 | 5/8 | 空库新增回显。原站为图片卡片，当前是表格，缺图库和状态分栏 |
| 5 | Add Property | Properties | 运营 | 39/42 | 一次点击可打开，保存后列表更新。缺原站分组长表单和草稿 |
| 6 | Properties / Property Listings | 本地展示 | — | 0/10 | 仅静态检查，待核对 New Listing、Lakeside Industrial Park |
| 7 | Properties / Buildings | 本地展示 | — | — | 仅静态检查，待核对 Add Building、The Grand Oak Residence |
| 8 | Properties / Units | Units | 运营 | 1/11 | A-101 可选 Harbor House，保存后显示房源名。缺当前承租人联查 |
| 9 | Properties / Vacant Units | 本地展示 | — | 0/8 | 仅静态检查，待核对 Units、Add Unit |
| 10 | Properties / Occupied Units | 本地展示 | — | 0/7 | 仅静态检查，待核对 Units、Add Unit |
| 11 | Properties / Property Types | 本地展示 | — | 2/2 | 仅静态检查，待核对 Add property type、Save |
| 12 | Properties / Amenities | 本地展示 | — | 2/2 | 仅静态检查，待核对 Add amenity、Save |
| 13 | Rentals / Tenants | Tenants | 运营 | 7/8 | 列表可开新增，姓名、电话、邮箱可见。缺租期、租金及付款状态联查 |
| 14 | Add Tenant | Tenants | 运营 | 14/17 | 可直达三字段表单。证件、附件等未接入 |
| 15 | Rentals / Applications | 本地展示 | — | 0/7 | 仅静态检查，待核对 New Application |
| 16 | Rentals / Leases | Leases | 运营 | 1/10 | 列表显示关联名称。空库创建合同由接口验证，未在界面完整录入 |
| 17 | Create Lease | Leases | 运营 | 14/16 | 可直达房间与租户选择、起止时间。缺合同附件和时间冲突校验 |
| 18 | Rentals / Rent Collection | Invoices | 财务 | 5/8 | 默认只查待收，清除后回查已收。手机宽度检查了首屏，未联动催收提醒 |
| 19 | Rentals / Rent Schedule | 本地展示 | — | — | 仅静态检查，待核对 Rent collection |
| 20 | Rentals / Security Deposits | 本地展示 | — | 0/6 | 仅静态检查，待核对 Collect Deposit、Refund |
| 21 | Rentals / Renewals | 本地展示 | — | 0/8 | 仅静态检查，待核对 All leases、Send offer |
| 22 | Rentals / Vacancies | 本地展示 | — | 0/7 | 仅静态检查，待核对 Applications、List unit |
| 23 | Sales / Sales Listings | 本地展示 | — | 0/8 | 仅静态检查，待核对 New Listing、Maple Grove Villas |
| 24 | Sales / Buyers | 本地展示 | — | 0/9 | 仅静态检查，待核对 Add Buyer |
| 25 | Sales / Offers | 本地展示 | — | 0/10 | 仅静态检查，待核对 New Offer |
| 26 | Sales / Deals | 本地展示 | — | — | 仅静态检查，待核对 New Offer、Under Contract |
| 27 | Sales / Commissions | 本地展示 | — | 0/7 | 仅静态检查，待核对 Agent commissions |
| 28 | Sales / Closing | 本地展示 | — | 0/7 | 仅静态检查，待核对 Deal pipeline |
| 29 | Leads & CRM / Leads | 本地展示 | — | 5/8 | 仅静态检查，待核对 Pipeline board、Add Lead |
| 30 | Leads & CRM / Inquiries | 本地展示 | — | 0/7 | 仅静态检查，待核对 Add Lead、Reply |
| 31 | Leads & CRM / Follow-ups | 本地展示 | — | 0/7 | 仅静态检查，待核对 Add Lead、Mark done |
| 32 | Leads & CRM / Viewings | 本地展示 | — | 0/8 | 仅静态检查，待核对 Week calendar、List |
| 33 | Schedule Viewing | 本地展示 | — | 5/11 | 仅静态检查，待核对 Viewings、Save draft |
| 34 | Leads & CRM / Agents | 本地展示 | — | 0/8 | 仅静态检查，待核对 Add Agent |
| 35 | Leads & CRM / Contacts | 本地展示 | — | 0/6 | 仅静态检查，待核对 Add Lead |
| 36 | Maintenance / Maintenance Requests | Maintenance Requests | 运营、维修 | 1/9 | 运营发起，维修查看详情派工，运营复查完工。隔离组织显示 0 条 |
| 37 | New Request | Maintenance Requests | 运营 | 6/11 | 可直达表单，录入 R-004，禁止预填维修商和完工说明。缺附件 |
| 38 | Maintenance / Work Orders | Maintenance Requests | 维修 | 5/8 | 从卡片开工及完工，状态与历史同步。原站含独立工单列表，当前一单对应一条报修 |
| 39 | Maintenance / Vendors | Vendors | 运营 | 4/9 | 运营可从空库新增，派单可选。未聚合供应商工时、工单量与费用 |
| 40 | Maintenance / Inspections | 本地展示 | — | 4/8 | 仅静态检查，待核对 Schedule Inspection、Export |
| 41 | Maintenance / Preventive Maintenance | 本地展示 | — | 0/7 | 仅静态检查，待核对 Create Work Order、Create job |
| 42 | Finance / Payments | Invoices | 财务 | 4/9 | 与应收共享状态，付款流水号可见。尚无独立收款明细账 |
| 43 | Record Payment | Invoices | 财务 | 4/8 | 详情必填凭证和方式，完成后退出待收。缺原站独立表单和分次收款 |
| 44 | Finance / Invoices | Invoices | 运营、财务 | 3/8 | 运营新增 1850、1450 两笔预览发票。缺按租户和楼盘联查、导出和出单 |
| 45 | Finance / Expenses | 本地展示 | — | 0/7 | 仅静态检查，待核对 Add Expense |
| 46 | Finance / Income | 本地展示 | — | 0/4 | 仅静态检查，待核对 Rent collection |
| 47 | Finance / Deposits | 本地展示 | — | 0/8 | 仅静态检查，待核对 Security deposits |
| 48 | Finance / Refunds | 本地展示 | — | 0/8 | 仅静态检查，待核对 Record Payment、Approve |
| 49 | Finance / Late Fees | 本地展示 | — | 0/8 | 仅静态检查，待核对 Rent collection、Waive |
| 50 | Finance / Owner Statements | 本地展示 | — | 0/9 | 仅静态检查，待核对 Generate statements、The Grand Oak Residence |
| 51 | Finance / Agent Commissions | 本地展示 | — | 0/7 | 仅静态检查，待核对 Sales commissions |
| 52 | Communication / Messages | 本地展示 | — | — | 仅静态检查，待核对 Email、All |
| 53 | Communication / Email | 本地展示 | — | 2/3 | 仅静态检查，待核对 Compose |
| 54 | Communication / SMS | 本地展示 | — | 4/5 | 仅静态检查，待核对 Templates、Send message |
| 55 | Communication / Notifications | 本地展示 | — | — | 仅静态检查，待核对 Mark all as read、Settings |
| 56 | Communication / Templates | 本地展示 | — | 1/2 | 仅静态检查，待核对 SMS、Email |
| 57 | Reports / Property Reports | 本地展示 | — | 0/8 | 仅静态检查，待核对 Print、Apply filters |
| 58 | Reports / Occupancy Reports | 本地展示 | — | 0/7 | 仅静态检查，待核对 Print、Apply filters |
| 59 | Reports / Rental Reports | 本地展示 | — | 0/7 | 仅静态检查，待核对 Print、Apply filters |
| 60 | Reports / Revenue Reports | 本地展示 | — | 0/5 | 仅静态检查，待核对 Print、Apply filters |
| 61 | Reports / Expense Reports | 本地展示 | — | 0/4 | 仅静态检查，待核对 Print、Apply filters |
| 62 | Reports / Tenant Reports | 本地展示 | — | 0/7 | 仅静态检查，待核对 Print、Apply filters |
| 63 | Reports / Maintenance Reports | 本地展示 | — | 0/6 | 仅静态检查，待核对 Print、Apply filters |
| 64 | Reports / Agent Reports | 本地展示 | — | 0/9 | 仅静态检查，待核对 Print、Apply filters |
| 65 | Reports / Financial Reports | 本地展示 | — | 0/8 | 仅静态检查，待核对 Print、Apply filters |
| 66 | Settings / General | 本地展示 | — | 0/12 | 仅静态检查，待核对 Save draft、Save changes |
| 67 | Settings / Company Profile | 本地展示 | — | 5/9 | 仅静态检查，待核对 Save draft、Save changes |
| 68 | Settings / Property Settings | 本地展示 | — | — | 仅静态检查，待核对 Add、Add |
| 69 | Settings / Rental Settings | 本地展示 | — | 5/15 | 仅静态检查，待核对 Save draft、Save changes |
| 70 | Settings / Payment Settings | 本地展示 | — | 9/10 | 仅静态检查，待核对 Save draft、Save changes |
| 71 | Settings / Notifications | 本地展示 | — | 0/4 | 仅静态检查，待核对 Save draft、Save changes |
| 72 | Settings / Localization | 本地展示 | — | 0/7 | 仅静态检查，待核对 Save draft、Save changes |
| 73 | Settings / Roles & Permissions | 本地展示 | — | 0/7 | 仅静态检查，待核对 Add role、Save permissions |
| 74 | Settings / Integrations | 本地展示 | — | — | 仅静态检查，待核对 Configure、Configure |
| 75 | Settings / Appearance | 本地展示 | — | 1/2 | 仅静态检查，待核对 Reset to default、UI states |
| 76 | My Profile | 本地展示 | — | 0/7 | 仅静态检查，待核对 Change photo、Save draft |
| 77 | Account Settings | 本地展示 | — | 8/12 | 仅静态检查，待核对 Account、Password |
| 78 | Security | 本地展示 | — | 1/5 | 仅静态检查，待核对 Change password、Try the 2FA screen |
| 79 | Properties / Property Details | 本地展示 | — | — | 仅静态检查，待核对 All Properties、Favorite |
