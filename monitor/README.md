# 自营策略管理台

生产网站由 React / TypeScript 和伦敦的 ASP.NET Core .NET 10 服务组成。当前阶段由运营者提供策略。公开页面提供历史回测。私有页面通过已有的运营者身份查看柜台账户、成交、持仓和风险状态，并保存每个策略的运营记录。

## 数据与身份

- 专户绑定配置见 [appsettings.Operator.json](backend/deploy/appsettings.Operator.json)。每个绑定包含 server、group、login、Magic、策略、品种、周期、生效时间与可验证的初始资金流水。绑定和资金口径改变时，需要新一轮对账。
- 真实资金流水、账户余额和净值来自只读 MT5 Manager 适配器。EA 心跳提供当前策略身份、Algo 权限、熔断与入场状态。对账使用独立数据来源，休市时核对账户新鲜度与心跳时间。
- `GET /api/operator/portfolio` 为运营端组合。`PUT /api/operator/strategies/{magic}/review` 持久化备注、下次复核日期和版本。版本冲突返回 409；重新读取后再保存。策略笔记分绑定、分运营者存放在现有 SQLite 数据库中。
- `GET /api/library/backtests` 读取历史报告与覆盖缺口。生产版本比较应匹配策略身份、二进制和参数。只有完全一致的模型、资金与窗口才能直接比较两份结果。
- 自营部署配置启用 `Monitor:OwnerDesk:Enabled`。客户社群、跟单与模拟交易入口在该部署下关闭。

## 运行与发布

从仓库根目录执行。后端需要 Windows x64 和 .NET 10 SDK，使用 MT5 Manager 时须在 `backend/libs/mt5` 安装券商许可的原生 SDK。

```powershell
dotnet test monitor/backend/QuantMonitor.sln
dotnet publish monitor/backend/src/QuantMonitor.Api/QuantMonitor.Api.csproj -c Release -r win-x64 --self-contained true -o <release-dir>
```

London Windows Service 加载生产 Manager 配置与运营者身份配置。发布时保留本机的 `appsettings.Local.json`、SQLite 数据和访问权限。Manager 凭证仅在服务端使用。正式包附带本次核准的 `appsettings.Operator.json`。先核对数据库写入目录、健康状态、私有端点鉴权，再切换前端。

```powershell
cd monitor/frontend
pnpm install --frozen-lockfile
pnpm run build
```

Netlify 发布 `dist`。前端构建需要 `VITE_API_BASE_URL`，以及运营者认证使用的 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_PUBLISHABLE_KEY`。只可在浏览器使用 publishable key；正式 API 密钥、service role 及 Manager 凭证保存在服务器侧。

生产验收包括公开研究可读、私有组合及笔记权限、已登录运营者的真实持仓与柜台资金流水对账、页面刷新后的备注持久化，以及 web API 更新期间 EA 心跳持续推进。
