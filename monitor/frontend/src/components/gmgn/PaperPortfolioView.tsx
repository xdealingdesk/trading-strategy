import React from 'react';
import {
  Award,
  Flame,
  RotateCcw,
  ShieldCheck,
  Trophy,
  Wallet,
} from 'lucide-react';
import type {
  PaperAccountDto,
  PaperClosedTradeDto,
  PaperPositionDto,
  SmartTraderProfileDto,
} from '../../types/arena';
import { fmtHoldDuration, fmtPct, fmtPrice, fmtUsd } from '../../lib/format';

interface PaperPortfolioViewProps {
  mode: 'portfolio' | 'rewards';
  account: PaperAccountDto | undefined;
  openPositions: PaperPositionDto[];
  closedTrades: PaperClosedTradeDto[];
  traders: SmartTraderProfileDto[];
  onSwitchMode: (accountMode: string, resetBalance: boolean) => Promise<void>;
  onClosePosition: (positionId: string, closePercent: number) => Promise<void>;
  onOpenSymbol: (symbol: string) => void;
  onSharePnl: (trade: {
    symbol: string;
    side: string;
    lots: number;
    entryPrice: number;
    exitPrice: number;
    netPnl: number;
    returnPct: number;
    zeroSwap: boolean;
  }) => void;
}

export const PaperPortfolioView: React.FC<PaperPortfolioViewProps> = ({
  mode,
  account,
  openPositions,
  closedTrades,
  traders,
  onSwitchMode,
  onClosePosition,
  onOpenSymbol,
  onSharePnl,
}) => {
  if (!account) {
    return (
      <div className="gm-panel rounded-xl p-8 text-center text-xs text-[#757E80]">
        正在加载模拟账户资产与赛季数据...
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Account Mode Switcher & Header Strip */}
      <div className="gm-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
        <div className="flex items-center gap-2.5">
          {mode === 'rewards' ? (
            <Trophy className="h-5 w-5 text-[#F2C366]" />
          ) : (
            <Wallet className="h-5 w-5 text-[#86D99F]" />
          )}
          <div>
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">
              {mode === 'rewards' ? 'S1 零过夜模拟交易赛季 & 考级排位榜' : '我的 CFD 模拟资产与权威结算账本'}
            </h2>
            <p className="text-[11px] text-[#757E80]">
              当前账户模式：<b className="text-[#86D99F]">{account.accountMode}</b> ({account.leverage}x 杠杆) · 赛季排名{' '}
              <b className="text-[#F2C366]">#{account.rankPosition}</b> · 赛季积分{' '}
              <b className="text-[#54ADFF]">{account.arenaPoints.toLocaleString()} PTS</b>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: 'SANDBOX', label: '沙盒练习 (100x)' },
            { id: 'RANKED_100X', label: '认证排位 (100x)' },
            { id: 'PRO_500X', label: '极速冲榜 (500x)' },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => void onSwitchMode(opt.id, false)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                account.accountMode === opt.id
                  ? 'border-[#86D99F] bg-[#86D99F]/15 text-[#86D99F]'
                  : 'border-[#252830] bg-[#0C0C0F] text-[#757E80] hover:text-[#F0F5F5]'
              }`}
            >
              {opt.label}
            </button>
          ))}

          <button
            type="button"
            onClick={() => void onSwitchMode(account.accountMode, true)}
            className="inline-flex items-center gap-1 rounded-lg border border-[#F2C366]/40 bg-[#F2C366]/12 px-2.5 py-1 text-[11px] font-bold text-[#F2C366] hover:bg-[#F2C366]/25"
          >
            <RotateCcw className="h-3 w-3" /> 重置 $100K
          </button>
        </div>
      </div>

      {/* 6 KPI Metric Tiles */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-6">
        {[
          { label: '虚拟净值 Equity', val: fmtUsd(account.equity), sub: `余额 ${fmtUsd(account.balance)}`, cls: 'text-[#F0F5F5]' },
          {
            label: '累计收益',
            val: fmtPct(account.cumulativeReturnPct),
            sub: fmtUsd(account.equity - account.initialCapital, true),
            cls: account.cumulativeReturnPct >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]',
          },
          {
            label: '今日盈亏',
            val: fmtUsd(account.todayPnl, true),
            sub: `浮盈 ${fmtUsd(account.floatingPnl, true)}`,
            cls: account.todayPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]',
          },
          {
            label: '保证金水平',
            val: account.usedMargin > 0 ? `${account.marginLevelPct.toFixed(0)}%` : '∞',
            sub: `已用 ${fmtUsd(account.usedMargin)}`,
            cls: account.marginLevelPct < 150 ? 'text-[#F26682]' : 'text-[#54ADFF]',
          },
          {
            label: '胜率 / 盈亏比',
            val: `${account.winRatePct.toFixed(1)}%`,
            sub: `PF ${account.profitFactor.toFixed(2)} · DD -${account.maxDrawdownPct.toFixed(1)}%`,
            cls: 'text-[#F0F5F5]',
          },
          {
            label: '零过夜仓息审计',
            val: fmtUsd(account.totalSwapPaid),
            sub: Math.abs(account.totalSwapPaid) < 0.01 ? '零过夜满分自律 ✓' : '含过夜仓息',
            cls: Math.abs(account.totalSwapPaid) < 0.01 ? 'text-[#86D99F]' : 'text-[#F2C366]',
          },
        ].map((k) => (
          <div key={k.label} className="gm-panel rounded-xl p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#757E80]">{k.label}</div>
            <div className={`font-mono-num mt-1 text-lg font-extrabold ${k.cls}`}>{k.val}</div>
            <div className="font-mono-num mt-0.5 text-[10.5px] text-[#757E80]">{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Season Rewards Cards (shown prominently in Rewards mode) */}
      {mode === 'rewards' && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {[
            {
              tier: '冠军奖励 · 周榜 #1 - #3',
              prize: '价值 $599 的 $100K Prop 考级直通券 + Pro 终身终端',
              rule: '零过夜合规 · 总回撤 < 10% · 交易天数 ≥ 5 天',
              accent: '#F2C366',
            },
            {
              tier: '精英奖励 · 周榜 #4 - #10',
              prize: '价值 $199 的 $25K Prop 考级券 + 实盘体验金补贴',
              rule: '自动进入全站「聪明钱池」，享受跟单流量分成',
              accent: '#86D99F',
            },
            {
              tier: '自律勋章 · 零仓息连胜任务',
              prize: '+500 赛季积分 + 专属 K 线黄金头像光环',
              rule: '连续 10 笔盈利且 Swap 严格等于 $0.00 自动点亮',
              accent: '#54ADFF',
            },
          ].map((r) => (
            <div
              key={r.tier}
              className="gm-panel rounded-xl border-t-2 p-4"
              style={{ borderTopColor: r.accent }}
            >
              <div className="flex items-center gap-1.5 text-xs font-extrabold" style={{ color: r.accent }}>
                <Flame className="h-4 w-4" /> {r.tier}
              </div>
              <div className="mt-1.5 text-sm font-bold text-[#F0F5F5]">{r.prize}</div>
              <div className="mt-1 text-[11px] text-[#757E80]">{r.rule}</div>
            </div>
          ))}
        </div>
      )}

      {/* Open Positions */}
      <div className="gm-panel overflow-hidden rounded-xl">
        <div className="flex items-center justify-between border-b border-[#22242A] px-4 py-2.5">
          <h3 className="text-xs font-extrabold text-[#F0F5F5]">
            当前模拟持仓 ({openPositions.length})
          </h3>
          <span className="text-[11px] text-[#757E80]">支持一键 50% 分批止盈 / 全平 / 生成炫耀战报卡</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#22242A] bg-[#111214] text-[10.5px] uppercase text-[#757E80]">
                <th className="px-3.5 py-2">品种 / 仓位</th>
                <th className="px-2.5 py-2">方向 / 手数</th>
                <th className="px-2.5 py-2 text-right">开仓 → 现价</th>
                <th className="px-2.5 py-2 text-right">SL / TP</th>
                <th className="px-2.5 py-2 text-right">保证金</th>
                <th className="px-2.5 py-2 text-right">浮动盈亏</th>
                <th className="px-3.5 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2027] font-mono-num">
              {openPositions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center font-sans text-xs text-[#757E80]">
                    当前空仓，前往「战壕」或「终端」一键模拟下单！
                  </td>
                </tr>
              ) : (
                openPositions.map((p) => (
                  <tr key={p.positionId} className="hover:bg-[#1B1D22]">
                    <td className="px-3.5 py-2.5 font-sans">
                      <button
                        type="button"
                        onClick={() => onOpenSymbol(p.symbol)}
                        className="font-mono-num font-extrabold text-[#F0F5F5] hover:text-[#86D99F]"
                      >
                        {p.symbol}
                      </button>
                      <div className="text-[10px] text-[#757E80]">
                        {p.sourceTag} · {p.zeroOvernight ? '🛡️零过夜' : '常规'}
                      </div>
                    </td>
                    <td className="px-2.5 py-2.5">
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${p.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                        {p.side} {p.lots.toFixed(2)}L
                      </span>
                    </td>
                    <td className="px-2.5 py-2.5 text-right text-[#F0F5F5]">
                      {fmtPrice(p.entryPrice, p.symbol)} → <span className="text-[#54ADFF]">{fmtPrice(p.currentPrice, p.symbol)}</span>
                    </td>
                    <td className="px-2.5 py-2.5 text-right text-[#757E80]">
                      {fmtPrice(p.stopLoss, p.symbol)} / {fmtPrice(p.takeProfit, p.symbol)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right text-[#C4CCCC]">{fmtUsd(p.usedMargin)}</td>
                    <td className={`px-2.5 py-2.5 text-right font-extrabold ${p.floatingPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                      {fmtUsd(p.floatingPnl, true)} ({fmtPct(p.returnOnMarginPct)})
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-sans">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void onClosePosition(p.positionId, 50)}
                          className="rounded bg-[#23252C] px-2 py-0.5 text-[10.5px] font-bold text-[#F2C366] hover:bg-[#323642]"
                        >
                          平50%
                        </button>
                        <button
                          type="button"
                          onClick={() => void onClosePosition(p.positionId, 100)}
                          className="rounded bg-[#F26682]/18 px-2 py-0.5 text-[10.5px] font-bold text-[#F26682] hover:bg-[#F26682] hover:text-[#0C0C0F]"
                        >
                          全平
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onSharePnl({
                              symbol: p.symbol,
                              side: p.side,
                              lots: p.lots,
                              entryPrice: p.entryPrice,
                              exitPrice: p.currentPrice,
                              netPnl: p.floatingPnl,
                              returnPct: p.returnOnMarginPct,
                              zeroSwap: p.zeroOvernight,
                            })
                          }
                          className="rounded bg-[#F2C366]/15 px-2 py-0.5 text-[10.5px] font-bold text-[#F2C366] hover:bg-[#F2C366]/30"
                        >
                          <Award className="mr-0.5 inline h-3 w-3" /> 晒单
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Closed History OR Arena Leaderboard */}
      {mode === 'rewards' ? (
        <div className="gm-panel overflow-hidden rounded-xl">
          <div className="border-b border-[#22242A] px-4 py-2.5 text-xs font-extrabold text-[#F0F5F5]">
            本周赛季总榜（前 10 名认证排位账户 &amp; 官方 AI 策略）
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#22242A] bg-[#111214] text-[10.5px] uppercase text-[#757E80]">
                  <th className="px-3.5 py-2">排名 / 交易员</th>
                  <th className="px-2.5 py-2">主攻品种</th>
                  <th className="px-2.5 py-2 text-right">30日收益率</th>
                  <th className="px-2.5 py-2 text-right">胜率 / PF</th>
                  <th className="px-2.5 py-2 text-right">最大回撤</th>
                  <th className="px-3.5 py-2 text-center">零仓息勋章</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2027] font-mono-num">
                {traders.map((t, i) => (
                  <tr key={t.traderId} className="hover:bg-[#1B1D22]">
                    <td className="px-3.5 py-2.5 font-sans">
                      <div className="flex items-center gap-2.5">
                        <span className={`font-mono-num w-5 font-extrabold ${i < 3 ? 'text-[#F2C366]' : 'text-[#757E80]'}`}>
                          #{i + 1}
                        </span>
                        <span
                          className="flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-extrabold text-[#0C0C0F]"
                          style={{ backgroundColor: t.avatarColor }}
                        >
                          {t.initials}
                        </span>
                        <div>
                          <div className="font-bold text-[#F0F5F5]">{t.handle}</div>
                          <div className="text-[10px] text-[#757E80]">{t.displayName}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-2.5 py-2.5 font-bold text-[#C4CCCC]">{t.primarySymbol}</td>
                    <td className="px-2.5 py-2.5 text-right font-extrabold text-[#86D99F]">
                      {fmtPct(t.return30dPct)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right text-[#F0F5F5]">
                      {t.winRatePct.toFixed(1)}% / <span className="text-[#54ADFF]">{t.profitFactor.toFixed(2)}</span>
                    </td>
                    <td className="px-2.5 py-2.5 text-right text-[#F26682]">-{t.maxDrawdownPct.toFixed(1)}%</td>
                    <td className="px-3.5 py-2.5 text-center font-sans">
                      {t.zeroOvernightCompliant ? (
                        <span className="gm-pill-green inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold">
                          <ShieldCheck className="h-3 w-3" /> 零过夜
                        </span>
                      ) : (
                        <span className="text-[10px] text-[#757E80]">常规</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="gm-panel overflow-hidden rounded-xl">
          <div className="border-b border-[#22242A] px-4 py-2.5 text-xs font-extrabold text-[#F0F5F5]">
            模拟盘历史已平仓明细 ({closedTrades.length})
          </div>
          <div className="max-h-[340px] overflow-auto">
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-[#111214] text-[10.5px] uppercase text-[#757E80]">
                <tr className="border-b border-[#22242A]">
                  <th className="px-3.5 py-2">单号 / 来源</th>
                  <th className="px-2.5 py-2">品种 / 方向</th>
                  <th className="px-2.5 py-2 text-right">开仓 → 平仓</th>
                  <th className="px-2.5 py-2 text-right">持仓时长</th>
                  <th className="px-2.5 py-2 text-right">佣金 / 仓息</th>
                  <th className="px-2.5 py-2 text-right">净盈亏</th>
                  <th className="px-3.5 py-2 text-right">战报卡</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2027] font-mono-num">
                {closedTrades.map((t) => (
                  <tr key={t.tradeId} className="hover:bg-[#1B1D22]">
                    <td className="px-3.5 py-2">
                      <div className="text-[#F0F5F5]">{t.tradeId}</div>
                      <div className="font-sans text-[10px] text-[#757E80]">
                        {t.sourceTag} · {t.exitReason}
                      </div>
                    </td>
                    <td className="px-2.5 py-2">
                      <span className="font-bold text-[#F0F5F5]">{t.symbol}</span>{' '}
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${t.side === 'LONG' ? 'gm-pill-green' : 'gm-pill-red'}`}>
                        {t.side} {t.lots}
                      </span>
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#C4CCCC]">
                      {fmtPrice(t.entryPrice, t.symbol)} → {fmtPrice(t.exitPrice, t.symbol)}
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#757E80]">{fmtHoldDuration(t.holdMinutes)}</td>
                    <td className="px-2.5 py-2 text-right text-[#757E80]">
                      {fmtUsd(t.commission)} / {fmtUsd(t.swap)}
                    </td>
                    <td className={`px-2.5 py-2 text-right font-extrabold ${t.netPnl >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'}`}>
                      {fmtUsd(t.netPnl, true)}
                    </td>
                    <td className="px-3.5 py-2 text-right font-sans">
                      <button
                        type="button"
                        onClick={() =>
                          onSharePnl({
                            symbol: t.symbol,
                            side: t.side,
                            lots: t.lots,
                            entryPrice: t.entryPrice,
                            exitPrice: t.exitPrice,
                            netPnl: t.netPnl,
                            returnPct: t.returnPct,
                            zeroSwap: Math.abs(t.swap) < 0.01,
                          })
                        }
                        className="rounded bg-[#F2C366]/15 px-2 py-0.5 text-[10.5px] font-bold text-[#F2C366] hover:bg-[#F2C366]/30"
                      >
                        生成 PNG 卡
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
