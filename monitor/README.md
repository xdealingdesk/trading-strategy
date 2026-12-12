# 自营策略管理台

生产网站由 React / TypeScript 和伦敦的 ASP.NET Core .NET 10 服务组成。当前阶段由运营者提供策略。公开页面提供历史回测。私有页面通过已有的运营者身份查看柜台账户、成交、持仓和风险状态，并保存每个策略的运营记录。

登录后在「明细与交易」提交市价开仓和按票全平。仅限三个 T 组专户，必须由绑定 EA 完成最终风控和交易。手动交易与自动策略共用同一账户的损益、回撤和风险限额。

## 数据与身份

- 私有组合页和 [C++20 客户端](../native/TradingX.Stream/README.md)订阅 `wss://<API 主机>/api/operator/stream`。首帧使用运营者 Supabase access token。服务端按精确账户组读取行情，发布全量组合、持仓与报价，详情见[推送与执行手册](../docs/operations/owner-stream.md)。连接正常时停用组合 REST 轮询，断线后最多每 10 秒获取一次只读快照。
- 专户绑定配置见 [appsettings.Operator.json](backend/deploy/appsettings.Operator.json)。每个绑定包含 server、group、login、Magic、策略、品种、周期、生效时间与可验证的初始资金流水。绑定和资金口径改变时，需要新一轮对账。
- 真实资金流水、账户余额和净值来自只读 MT5 Manager 适配器。EA 心跳提供当前策略身份、Algo 权限、熔断与入场状态。对账使用独立数据来源，休市时核对账户新鲜度与心跳时间。
- `GET /api/operator/portfolio` 返回运营组合。`PUT /api/operator/strategies/{magic}/review` 必须带上读取时的 `review.bindingId` 与版本。任一不符返回 409。策略笔记分绑定、分运营者保存。原有专户的 `LegacyReviewFingerprint` 仅在完整绑定完全匹配时沿用旧笔记，新增绑定省略该字段。
- `GET /api/library/backtests` 读取历史报告、覆盖缺口与公开研究清单。新增策略时同步更新 `OwnerDesk.Studies`。该清单只包含公开元数据，管理台核对策略 ID、Magic、品种、周期、资金、杠杆、EX5 与参数 SHA-256，再按模型与窗口对照。缺失或多份匹配的报告均不取值。
- `OwnerDesk.Correlation` 是离线研究样本，按两策略活跃日期的并集计算日损益 Pearson 相关系数，H1 末价用于估算浮盈亏。共同持仓占比使用持仓时间交集除以并集。更新报告和研究清单时，以 [MTM 对照表](../docs/review/evidence/2026-12-12-diversified-correlation.csv) 的 `pooled` 行核对样本、窗口、指纹与缺口说明。
- 自营部署配置启用 `Monitor:OwnerDesk:Enabled`。客户社群、跟单与模拟交易入口在该部署下关闭。

## 收益和回撤

- 净损益等于绑定期内成交的已入账净额加当前持仓浮盈亏，计入佣金、库存费和其他费用。绑定后有出入金时简单收益率留空。账户余额与净值保留柜台原值。
- 每个核对通过的策略按「绑定时本金 + 累计净损益」采样，后续出入金不计入峰谷。当前回撤为 `(历史采样峰值 - 当前调整净值) / 历史采样峰值`，最大回撤取历次当前回撤的最大值。组合以全部账户同一批次的合计调整净值独立计算。任一绑定未核对、数据冲突或时间戳不同步时停止组合采样。
- 后台每 15 秒及查询时读取最新柜台批次。重复批次只计一次。首次采样后需再有一笔有效样本才展示回撤。SQLite 的 `operator_drawdowns` 保存峰值、最大回撤、样本数、起止时间和最大采样间隔。重启保留记录，账户或绑定变化重置相关策略和组合，成员变化不重置原策略。
- 采样期之前、两次采样之间或停机期间的峰谷不在统计内。策略明细另列 EA 自报的峰值及回撤，仅在 EA 心跳和绑定匹配且字段齐全时显示。EA 数值不进入柜台回撤统计。Windows Application 事件 4140 为逐户对账状态，4141 为组合回撤是否已有至少两个有效样本。

## 运行与发布

从仓库根目录执行。后端需要 Windows x64 和 .NET 10 SDK，使用 MT5 Manager 时须在 `backend/libs/mt5` 安装券商许可的原生 SDK。

```powershell
dotnet test monitor/backend/QuantMonitor.sln
dotnet publish monitor/backend/src/QuantMonitor.Api/QuantMonitor.Api.csproj -c Release -r win-x64 --self-contained true -o <release-dir>
```

London Windows Service 加载生产 Manager 配置与运营者身份配置。发布时保留本机的 `appsettings.Local.json`、SQLite 数据和访问权限。Manager 凭证仅在服务端使用。正式包附带本次核准的 `appsettings.Operator.json`。先核对数据库写入目录、健康状态、私有端点鉴权，再切换前端。

发布前在写入原生回测档案后运行下列只读检查。发布后去掉 `-Preflight` 再执行一次，校验线上清单与仓库逐项一致。

```powershell
pwsh -File monitor/backend/deploy/Test-OwnerDesk.ps1 -Api <https-api-origin> -Preflight
```

```powershell
cd monitor/frontend
pnpm install --frozen-lockfile
pnpm run build
```

Netlify 发布 `dist`。前端构建需要 `VITE_API_BASE_URL`，以及运营者认证使用的 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_PUBLISHABLE_KEY`。只可在浏览器使用 publishable key；正式 API 密钥、service role 及 Manager 凭证保存在服务器侧。

生产验收包括公开研究可读、私有组合及笔记权限、已登录运营者的真实持仓与柜台资金流水对账、页面刷新后的备注持久化，以及 web API 更新期间 EA 心跳持续推进。
