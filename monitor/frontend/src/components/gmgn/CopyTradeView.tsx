import React, { useState } from 'react';
import {
  Bot,
  Copy,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  Trophy,
} from 'lucide-react';
import type { PaperCopyTaskDto, SmartTraderProfileDto } from '../../types/arena';
import { fmtPct, fmtUsd } from '../../lib/format';

interface CopyTradeViewProps {
  tasks: PaperCopyTaskDto[];
  traders: SmartTraderProfileDto[];
  onCreateTask: (payload: {
    targetTraderId: string;
    sizingMode: string;
    fixedLots: number;
    maxRiskUsd: number;
    exitMode: string;
    customTpPct?: number | null;
    customSlPct?: number | null;
    forceZeroOvernight: boolean;
  }) => Promise<void>;
  onToggleTask: (taskId: string, active: boolean) => Promise<void>;
  onDeleteTask: (taskId: string) => Promise<void>;
}

export const CopyTradeView: React.FC<CopyTradeViewProps> = ({
  tasks,
  traders,
  onCreateTask,
  onToggleTask,
  onDeleteTask,
}) => {
  const [selectedTraderId, setSelectedTraderId] = useState(traders[0]?.traderId ?? 'ea-gr-s2');
  const [sizingMode, setSizingMode] = useState<'FIXED_LOT' | 'RISK_PCT' | 'PROPORTIONAL'>('FIXED_LOT');
  const [fixedLots, setFixedLots] = useState('0.5');
  const [maxRiskUsd, setMaxRiskUsd] = useState('500');
  const [exitMode, setExitMode] = useState<'MIRROR_AUTO' | 'CUSTOM_TPSL' | 'MANUAL'>('MIRROR_AUTO');
  const [customTp, setCustomTp] = useState('2.0');
  const [customSl, setCustomSl] = useState('1.0');
  const [forceZeroOvernight, setForceZeroOvernight] = useState(true);
  const [creating, setCreating] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTraderId || creating) return;
    setCreating(true);
    try {
      await onCreateTask({
        targetTraderId: selectedTraderId,
        sizingMode,
        fixedLots: Math.max(0.01, parseFloat(fixedLots) || 0.5),
        maxRiskUsd: Math.max(50, parseFloat(maxRiskUsd) || 500),
        exitMode,
        customTpPct: exitMode === 'CUSTOM_TPSL' ? parseFloat(customTp) || 2.0 : null,
        customSlPct: exitMode === 'CUSTOM_TPSL' ? parseFloat(customSl) || 1.0 : null,
        forceZeroOvernight,
      });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_330px]">
      {/* Left: Active Copy-Trade Tasks + Smart Money Directory */}
      <div className="min-w-0 space-y-3">
        {/* Active Tasks Table */}
        <div className="gm-panel overflow-hidden rounded-xl">
          <div className="flex items-center justify-between border-b border-[#22242A] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Copy className="h-4 w-4 text-[#86D99F]" />
              <h2 className="text-sm font-extrabold text-[#F0F5F5]">
                我的模拟跟单任务 ({tasks.length} / 10)
              </h2>
            </div>
            <span className="gm-pill-green rounded px-2 py-0.5 text-[10.5px] font-bold">
              0 平台费 · 仿真真实点差滑点
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[660px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#22242A] bg-[#111214] text-[10.5px] uppercase whitespace-nowrap text-[#757E80]">
                  <th className="px-3 py-2">状态 / 目标席位</th>
                  <th className="px-2 py-2">仓位模式</th>
                  <th className="px-2 py-2">离场策略</th>
                  <th className="px-2 py-2 text-center">零过夜</th>
                  <th className="px-2 py-2 text-right">跟单笔数</th>
                  <th className="px-2 py-2 text-right">累计模拟盈亏</th>
                  <th className="px-3 py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2027]">
                {tasks.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-xs text-[#757E80]">
                      暂无运行中的模拟跟单任务，可在右侧一键跟单官方量化 EA 或榜首高手。
                    </td>
                  </tr>
                ) : (
                  tasks.map((t) => (
                    <tr key={t.taskId} className="hover:bg-[#1B1D22]">
                      <td className="px-3.5 py-2.5">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              t.active ? 'bg-[#86D99F] shadow-[0_0_6px_#86D99F]' : 'bg-[#5D6466]'
                            }`}
                          />
                          <div>
                            <div className="font-bold text-[#F0F5F5]">{t.targetHandle}</div>
                            <div className="text-[10px] text-[#757E80]">
                              {t.targetBadge} · {t.taskId}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="font-mono-num px-2.5 py-2.5 text-[#C4CCCC]">
                        {t.sizingMode === 'FIXED_LOT'
                          ? `固定 ${t.fixedLots.toFixed(2)} Lot`
                          : `单笔风控 $${t.maxRiskUsd}`}
                      </td>
                      <td className="px-2.5 py-2.5 text-[11px] text-[#C4CCCC]">
                        {t.exitMode === 'MIRROR_AUTO'
                          ? '同步跟随平仓'
                          : t.exitMode === 'CUSTOM_TPSL'
                            ? `自设 TP ${t.customTpPct}% / SL ${t.customSlPct}%`
                            : '手动接管平仓'}
                      </td>
                      <td className="px-2 py-2.5 text-center whitespace-nowrap">
                        {t.forceZeroOvernight ? (
                          <span className="gm-pill-green inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap">
                            <ShieldCheck className="h-3 w-3 shrink-0" /> 21:30强平
                          </span>
                        ) : (
                          <span className="text-[10px] text-[#757E80]">未锁</span>
                        )}
                      </td>
                      <td className="font-mono-num px-2.5 py-2.5 text-right text-[#F0F5F5]">
                        {t.copiedTradesCount} 笔
                      </td>
                      <td
                        className={`font-mono-num px-2.5 py-2.5 text-right font-extrabold ${
                          t.copiedNetPnlUsd >= 0 ? 'text-[#86D99F]' : 'text-[#F26682]'
                        }`}
                      >
                        {fmtUsd(t.copiedNetPnlUsd, true)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void onToggleTask(t.taskId, !t.active)}
                            className="rounded bg-[#23252C] p-1.5 text-[#C4CCCC] hover:bg-[#323642] hover:text-white"
                            title={t.active ? '暂停跟单' : '恢复跟单'}
                          >
                            {t.active ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 text-[#86D99F]" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDeleteTask(t.taskId)}
                            className="rounded bg-[#F26682]/15 p-1.5 text-[#F26682] hover:bg-[#F26682] hover:text-[#0C0C0F]"
                            title="删除跟单任务"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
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

        {/* Smart Money & Official EA Leaderboard */}
        <div className="gm-panel overflow-hidden rounded-xl">
          <div className="flex items-center justify-between border-b border-[#22242A] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Trophy className="h-4 w-4 text-[#F2C366]" />
              <h3 className="text-sm font-extrabold text-[#F0F5F5]">
                精选可跟单顶级席位 &amp; 官方认证量化 EA 榜
              </h3>
            </div>
            <span className="text-[11px] text-[#757E80]">全部基于服务端权威结算，零 P 图</span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 p-3 md:grid-cols-2">
            {traders.map((tr) => {
              const selected = tr.traderId === selectedTraderId;
              return (
                <div
                  key={tr.traderId}
                  onClick={() => setSelectedTraderId(tr.traderId)}
                  className={`cursor-pointer rounded-xl border p-3 transition ${
                    selected
                      ? 'border-[#86D99F] bg-[#19201D]'
                      : 'border-[#23252C] bg-[#17181B] hover:border-[#343844]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-extrabold text-[#0C0C0F]"
                        style={{ backgroundColor: tr.avatarColor }}
                      >
                        {tr.initials}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-extrabold text-[#F0F5F5]">
                            {tr.handle}
                          </span>
                          {tr.isOfficialEa && (
                            <span className="gm-pill-blue inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-[9px] font-bold">
                              <Bot className="h-2.5 w-2.5" /> 官方EA
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[10.5px] text-[#757E80]">
                          主攻 {tr.primarySymbol} · {tr.followersCount.toLocaleString()} 人跟单
                        </div>
                      </div>
                    </div>

                    <div className="font-mono-num text-right">
                      <div className="text-sm font-extrabold text-[#86D99F]">
                        {fmtPct(tr.return30dPct)}
                      </div>
                      <div className="text-[10px] text-[#757E80]">30日收益</div>
                    </div>
                  </div>

                  <div className="font-mono-num mt-2.5 grid grid-cols-4 gap-1 border-t border-[#22242A] pt-2 text-[10.5px]">
                    <div>
                      <span className="text-[#757E80]">胜率</span>
                      <div className="font-bold text-[#F0F5F5]">{tr.winRatePct.toFixed(1)}%</div>
                    </div>
                    <div>
                      <span className="text-[#757E80]">PF</span>
                      <div className="font-bold text-[#54ADFF]">{tr.profitFactor.toFixed(2)}</div>
                    </div>
                    <div>
                      <span className="text-[#757E80]">回撤</span>
                      <div className="font-bold text-[#F26682]">-{tr.maxDrawdownPct.toFixed(1)}%</div>
                    </div>
                    <div className="text-right">
                      <span className="text-[#757E80]">零仓息</span>
                      <div className={tr.zeroOvernightCompliant ? 'font-bold text-[#86D99F]' : 'text-[#F2C366]'}>
                        {tr.zeroOvernightCompliant ? '合规 ✓' : '含过夜'}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Right: GMGN-Exact Copy Trade Creation Form */}
      <form onSubmit={(e) => void handleSubmit(e)} className="gm-panel h-fit rounded-xl p-4">
        <div className="flex items-center gap-2 border-b border-[#22242A] pb-3">
          <Plus className="h-4 w-4 text-[#86D99F]" />
          <h3 className="text-sm font-extrabold text-[#F0F5F5]">创建模拟跟单任务</h3>
        </div>

        <div className="mt-3.5 space-y-3.5 text-xs">
          <div>
            <label className="mb-1 block text-[11px] text-[#C4CCCC]">跟单目标 (Copy From)</label>
            <select
              value={selectedTraderId}
              onChange={(e) => setSelectedTraderId(e.target.value)}
              className="w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-2 text-xs font-semibold text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
            >
              {traders.map((tr) => (
                <option key={tr.traderId} value={tr.traderId}>
                  {tr.handle} ({tr.primarySymbol} · 30D {fmtPct(tr.return30dPct)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[#C4CCCC]">下单仓位模式</label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { id: 'FIXED_LOT', label: '固定手数' },
                { id: 'RISK_PCT', label: '风控限额' },
                { id: 'PROPORTIONAL', label: '净值等比' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSizingMode(opt.id as typeof sizingMode)}
                  className={`rounded-lg border py-1.5 text-[11px] font-bold transition ${
                    sizingMode === opt.id
                      ? 'border-[#86D99F] bg-[#86D99F]/15 text-[#86D99F]'
                      : 'border-[#252830] bg-[#0C0C0F] text-[#757E80]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-[11px] text-[#757E80]">单笔跟单手数 (Lots)</label>
              <input
                type="text"
                value={fixedLots}
                onChange={(e) => setFixedLots(e.target.value)}
                className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-2 text-xs font-bold text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#757E80]">单笔最大风险 ($)</label>
              <input
                type="text"
                value={maxRiskUsd}
                onChange={(e) => setMaxRiskUsd(e.target.value)}
                className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-2 text-xs font-bold text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[#C4CCCC]">离场平仓方式</label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { id: 'MIRROR_AUTO', label: '自动跟平' },
                { id: 'CUSTOM_TPSL', label: '自设止盈损' },
                { id: 'MANUAL', label: '手动平仓' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setExitMode(opt.id as typeof exitMode)}
                  className={`rounded-lg border py-1.5 text-[11px] font-bold transition ${
                    exitMode === opt.id
                      ? 'border-[#54ADFF] bg-[#158FFF]/15 text-[#54ADFF]'
                      : 'border-[#252830] bg-[#0C0C0F] text-[#757E80]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {exitMode === 'CUSTOM_TPSL' && (
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-[11px] text-[#86D99F]">自动止盈 TP (%)</label>
                <input
                  type="text"
                  value={customTp}
                  onChange={(e) => setCustomTp(e.target.value)}
                  className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs font-bold text-[#86D99F]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#F26682]">自动止损 SL (%)</label>
                <input
                  type="text"
                  value={customSl}
                  onChange={(e) => setCustomSl(e.target.value)}
                  className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs font-bold text-[#F26682]"
                />
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setForceZeroOvernight((v) => !v)}
            className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-[11px] font-bold transition ${
              forceZeroOvernight
                ? 'border-[#86D99F]/50 bg-[#86D99F]/12 text-[#86D99F]'
                : 'border-[#2A2D36] bg-[#0C0C0F] text-[#757E80]'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4" />
              强制 21:30 UTC 零过夜自动平仓
            </span>
            <span>{forceZeroOvernight ? '已开启' : '关闭'}</span>
          </button>

          <button
            type="submit"
            disabled={creating || tasks.length >= 10}
            className="w-full rounded-lg bg-[#86D99F] py-2.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9ee5b4] disabled:opacity-50"
          >
            {creating ? '创建中...' : '立即启动模拟跟单'}
          </button>
        </div>
      </form>
    </div>
  );
};
