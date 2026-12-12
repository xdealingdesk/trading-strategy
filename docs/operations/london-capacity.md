# London EA 主机容量与扩容验收

本文记录扩容当时的六终端、26 策略快照。当前运行集和维护基线见[现金策略手册](owner-cash.md)。

## 已执行变更

[高确信] 用户确认维护窗口后，于 2026-12-12 14:17–14:21 AEDT 将原实例从 `t3.medium` 扩容至 `t3.large`。Elastic IP、实例 ID 与原 gp3 根卷保持一致。变配前 6 个终端均正常退出，26 份 EA 持久状态已备份，实例停止后提交应用一致性快照 `snap-077447efc1a20d34b`。服务器上的验收记录位于 `C:\MT5-Quant\Monitor\backup\capacity-20261212-t3large`。

| 验收项 | 恢复结果 |
| --- | --- |
| 系统 | 两项 EC2 状态检查 OK，SSM 在线。Windows 可见内存 7,974 MiB，六终端恢复后可用 5,396 MiB |
| 服务 | QuantMonitorApi 运行，Caddy 监听 443，原公网 HTTPS 端点返回 26 个在线 SHADOW 策略。6 个 EA watchdog 均为 Ready |
| 影子账本 | 按 26 个 magic 比对，13 个持仓的 ticket、方向、手数、入场价、时间、SL、TP 与停机前一致。已实现收益、退出计数、日损锁、熔断状态一致 |
| 券商账户 | 重启前后分别只读检查 5 个账户的全部挂单、持仓、余额与净值，各户挂单与持仓均为零，余额与净值均为 USD 10,000 |

[高确信] AWS 于 14:30:38 AEDT 将该快照标记为 `completed`、进度 100%，源卷 ID 正确；本次未另建测试实例执行从快照启动的演练。原根卷及本次快照的 EBS `Encrypted` 均为 false。本次快照的 `CreateVolumePermissions` 为空，未向其他账户或公众共享。根卷包含生产配置。拟作长期灾备时应创建 KMS 加密的快照副本，验证卷恢复能力，在后续窗口从加密卷启动，并按保留策略处理原备份。

## 2026-12-12 14:07 AEDT 观测

[高确信] EC2、CloudWatch、SSM 与公网策略 API 的观测来自同一台 London Windows 主机。实例为 `i-0ff33f8f70e98c4d0`，位于 `eu-west-2c`，已使用 `t3.medium`、Unlimited CPU credits、一个 200 GiB gp3 根卷及一个 Elastic IP。该实例不属于 Auto Scaling Group。

| 项目 | 实测值 | 运营含义 |
| --- | --- | --- |
| 内存 | Windows 可见 3,920 MiB。12 秒采样期间 Available MBytes 为 812–817 MiB | 当时有 6 个 MT5 终端与 QuantMonitorApi，未运行 Strategy Tester worker |
| 分页 | 分页文件分配 1,408 MiB，已用 329 MiB，开机以来峰值 474 MiB；采样期间 Pages Output/sec 为 0 | 当前采样没有观测到持续写页。近 24 小时 Windows System 中未检出资源耗尽事件 2004 |
| CPU | 近 24 小时 288 个 5 分钟均值，平均 14.96%，P95 为 53.37%。时段内最大单个数据点为 100% | 最低 CPUCreditBalance 为 267.50，CPUSurplusCreditBalance 和 CPUSurplusCreditsCharged 均为 0 |
| 磁盘和监控 | C 盘约剩 172 GiB；EC2 状态检查 24 小时无失败。该区域未查到 CWAgent 指标，主机未安装 CloudWatch Agent | 可验证 CPU 历史，无法从 CloudWatch 给出过去一天的最低可用 RAM |
| 交易 | 6 个 terminal64 进程，26/26 个策略心跳为 TxCore 1.4.2 SHADOW；当前进程和服务均未发现旧 Python runner | 三个候选账号当前亦为 SHADOW。网站的“在线”说明 EA 有心跳，需另看 `runMode` 判断是否向 broker 发单 |
| 券商对账 | 通过已运行的 5 个指定终端只读查询，5 个 login 均连接 GoldenRiverHolding-Trade，各自 balance 和 equity 为 10,000 USD，全账户 open orders 与 positions 均为 0 | 影子账本与此同时有虚拟持仓。此次点查不能代替停机前的实时对账 |

## 容量决策

[中确信] 当前优先选择 `t3.large`，增加 4 GiB 给交易终端、API 与 Windows 服务留出余量。实测不足以证明需要持续高 CPU 型。两种 T3 均在目标 AZ 的 instance-type offerings 中，实际启动容量需在窗口内验证。多人回测及优化应放在独立 tester worker。现有 `S2-XHS` 目录正承载 S2 的前向终端，占用该目录跑回测会中断其心跳。

| London Windows 共享按需实例 | vCPU / GiB | USD/小时 | 按 730 小时 USD/月 | 较现配置增量 |
| --- | ---: | ---: | ---: | ---: |
| t3.medium | 2 / 4 | 0.0656 | 47.89 | — |
| t3.large | 2 / 8 | 0.1220 | 89.06 | +41.17 |
| t3.xlarge | 4 / 16 | 0.2624 | 191.55 | +143.66 |

[高确信] Price List API 的有效日期为 2026-12-01。计价按实例当前的 `UsageOperation=RunInstances:0002`、`regionCode=eu-west-2`、Windows、Shared、Used、无预装软件选取。表内为实例费，EBS、公网 IPv4、数据传输、税费与可能的 surplus credits 另计。[AWS EC2 On-Demand](https://aws.amazon.com/ec2/pricing/on-demand/)

## 已核准维护窗口内的步骤

1. 从 Manager 或已连接终端重查 5 个 login 的全部持仓和挂单，记录每个 terminal 的路径、profile、magic、模式、状态文件和手工 hold。保留 EA 实例的影子头寸与风控锁。若存在券商侧敞口，先落实停机期间的持仓管理职责。
2. 暂停 tester 作业，对 6 个运行路径分别使用 `Stop-TxHost.ps1 -TerminalDir <path> -Hold`。确认 EA 正常退出并保存状态。如遇强制结束，先对状态文件与最近心跳做一致性检查。停止写入后创建可回滚的 EBS 备份，记录快照 ID。
3. 走 EC2 Stop → Stopped → ModifyInstanceAttribute(instanceType=t3.large) → Start。等待两项实例检查与 SSM Online。该主机已经关联 Elastic IP，外部地址应保持；仍须从公网验证 TLS 与原监控入口。[AWS 实例变配说明](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/change-instance-type-of-ebs-backed-instance.html)
4. 按变更前记录恢复每个终端。专属绑定见 `mql5/deploy/accounts.json`；共享库见 `mql5/deploy/library.json`。对维护前已经手工 hold 的实例保留运维状态。当前六终端预期为 SHADOW。
5. 验收六个预期进程、每个 login/magic 的唯一心跳、26 个策略的模式、虚拟持仓/风控锁恢复、券商订单与持仓增量、API 数据源、网站结果数。同时记录空闲内存、Pages Output/sec 与一次代表性峰值负载。新增策略或启停策略后用当次基线取代固定数量。
6. 若无法恢复业务，保留错误日志，按同一停启流程切回原实例类型。仅在发现卷内容损坏时另走卷恢复，并逐笔对账快照以后发生的券商事件。

维护窗口会同时影响自动策略管理、报价心跳与网站后端。broker 已接受的服务器端订单及 SL/TP 按 broker 规则继续生效。
