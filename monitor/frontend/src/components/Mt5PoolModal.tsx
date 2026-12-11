import React, { useState } from 'react';
import { Lock, Plus, Radio, RefreshCw, Server, Trash2, X } from 'lucide-react';
import type { AddMt5PoolAccountRequest, Mt5PoolAccountDto } from '../types/quant';
import { fmtUsd } from '../lib/format';

interface Mt5PoolModalProps {
  open: boolean;
  accounts: Mt5PoolAccountDto[];
  loading: boolean;
  defaultServer: string;
  isNativeManagerMode?: boolean;
  groupMask?: string;
  onClose: () => void;
  onRefresh: () => void;
  onAddAccount: (req: AddMt5PoolAccountRequest) => Promise<void>;
  onRemoveAccount: (login: number) => Promise<void>;
}

export const Mt5PoolModal: React.FC<Mt5PoolModalProps> = ({
  open,
  accounts,
  loading,
  defaultServer,
  isNativeManagerMode = false,
  groupMask = 'GR\\Test\\STP_TEST',
  onClose,
  onRefresh,
  onAddAccount,
  onRemoveAccount,
}) => {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [server, setServer] = useState(defaultServer || 'GoldenRiverHolding-Trade');
  const [name, setName] = useState('');
  const [group, setGroup] = useState('GR\\Test\\STP_TEST');
  const [timeframe, setTimeframe] = useState('M30');
  const [tag, setTag] = useState('GR-Test-STP');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedLogin = Number(login.trim());
    if (!Number.isInteger(parsedLogin) || parsedLogin <= 0 || !password.trim() || !server.trim()) {
      return;
    }
    setSubmitting(true);
    try {
      await onAddAccount({
        login: parsedLogin,
        password: password.trim(),
        server: server.trim(),
        name: name.trim() || `GR Strategy ${parsedLogin}`,
        group: group.trim() || 'GR\\Test\\STP_TEST',
        timeframe,
        tag: tag.trim() || 'GR-Test-STP',
      });
      setLogin('');
      setPassword('');
      setName('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="gm-panel flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#2A2D36] bg-[#111214] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#22242A] bg-[#0C0C0F] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-[#86D99F]" />
            <div>
              <h3 className="text-sm font-extrabold text-[#F0F5F5]">
                {isNativeManagerMode
                  ? 'MT5 Manager API 原生全组扫描池 (只读直连)'
                  : '真实 MT5 策略账号池管理 (只读观摩直连)'}
              </h3>
              <p className="text-[11px] text-[#757E80]">
                {isNativeManagerMode
                  ? `已直连 MetaQuotes 原生 C++ Manager API · 自动扫描组别 ${groupMask} 内全部实盘账户与 Deals`
                  : '支持无限扩容至 10–100+ 真实 MT5 账号 · 伦敦 EC2 每 5 秒拉取真实 MQ Deals 与持仓'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onRefresh}
              className="rounded-lg border border-[#262932] bg-[#15161A] p-1.5 text-[#C4CCCC] hover:border-[#86D99F] hover:text-white"
              title="刷新同步状态"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#86D99F]' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#262932] bg-[#15161A] p-1.5 text-[#C4CCCC] hover:border-[#F26682] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="space-y-4 overflow-y-auto p-5">
          {/* Active Real Pool Table */}
          <div>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-bold text-[#C4CCCC]">
                当前已接入实盘账号 ({accounts.length})
              </span>
              <span className="font-mono-num text-[10.5px] text-[#757E80]">
                密码仅存储于伦敦服务器本机，接口绝不明文返回
              </span>
            </div>
            <div className="overflow-hidden rounded-xl border border-[#22242A] bg-[#0C0C0F]">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#1E2027] text-[10px] uppercase text-[#757E80]">
                    <th className="px-3 py-2">状态 / Login</th>
                    <th className="px-2.5 py-2">名称 / 组别</th>
                    <th className="px-2.5 py-2 text-right">余额 / 净值</th>
                    <th className="px-2.5 py-2 text-right">Deals / 持仓</th>
                    <th className="px-3 py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A1C22]">
                  {accounts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-[#757E80]">
                        暂无已配置 MT5 账号，请在下方添加只读观摩账号
                      </td>
                    </tr>
                  ) : (
                    accounts.map((acc) => (
                      <tr key={acc.login} className="hover:bg-[#15161A]">
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-2 w-2 rounded-full ${
                                acc.connected
                                  ? 'bg-[#86D99F] shadow-[0_0_6px_#86D99F]'
                                  : 'bg-[#F2C366]'
                              }`}
                            />
                            <span className="font-mono-num font-bold text-[#F0F5F5]">
                              {acc.login}
                            </span>
                            <span className="rounded bg-[#22242A] px-1.5 py-0.2 font-mono-num text-[9px] font-bold text-[#86D99F]">
                              {acc.tradeMode}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[10px] text-[#757E80]">
                            {acc.server} · 1:{acc.leverage || 500}
                          </div>
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="font-semibold text-[#F0F5F5]">{acc.name}</div>
                          <div className="font-mono-num text-[10px] text-[#757E80]">{acc.group}</div>
                          {acc.error && (
                            <div className="mt-0.5 text-[10px] text-[#F2C366]">{acc.error}</div>
                          )}
                        </td>
                        <td className="font-mono-num px-2.5 py-2 text-right">
                          <div className="font-bold text-[#F0F5F5]">{fmtUsd(acc.balance)}</div>
                          <div className="text-[10px] text-[#757E80]">净值 {fmtUsd(acc.equity)}</div>
                        </td>
                        <td className="font-mono-num px-2.5 py-2 text-right text-[#C4CCCC]">
                          <div>{acc.dealsCount} Deals</div>
                          <div className="text-[10px] text-[#757E80]">
                            {acc.openPositionsCount} 持仓
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          {isNativeManagerMode ? (
                            <span className="font-mono-num rounded bg-[#18261E] px-2 py-0.5 text-[10px] font-bold text-[#86D99F]">
                              AUTO SCAN
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void onRemoveAccount(acc.login)}
                              className="rounded-md border border-[#2A2D36] bg-[#18191E] p-1.5 text-[#757E80] transition hover:border-[#F26682] hover:text-[#F26682]"
                              title="从监控池移除"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Native Manager Info Banner OR Add New Real MT5 Account Form */}
          {isNativeManagerMode ? (
            <div className="rounded-xl border border-[#86D99F]/30 bg-[#121D18] p-4 text-xs">
              <div className="font-extrabold text-[#86D99F]">
                原生 MetaQuotes C++ MT5 Manager API 自动组扫描已激活
              </div>
              <p className="mt-1.5 leading-relaxed text-[#C4CCCC]">
                当前服务端直接通过 <code className="font-mono-num text-[#F0F5F5]">MT5APIManager64.dll</code>{' '}
                订阅 <code className="font-mono-num text-[#86D99F]">{groupMask}</code> 组内所有交易账户、实时持仓与历史
                Deals 事件流。后续在 MT5 Admin / Manager 中向该组新增任何策略账号，Trading X 将自动纳管监控，无需手动录入任何密码。
              </p>
            </div>
          ) : (
          <form
            onSubmit={handleSubmit}
            className="space-y-3 rounded-xl border border-[#22242A] bg-[#15161A] p-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-[#F0F5F5]">
                <Plus className="h-3.5 w-3.5 text-[#86D99F]" />
                接入新的真实 MT5 策略账号
              </div>
              <span className="inline-flex items-center gap-1 text-[10.5px] text-[#86D99F]">
                <Lock className="h-3 w-3" /> 仅填只读观摩密码 (Investor)
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[10.5px] font-semibold text-[#757E80]">
                  MT5 账号 Login *
                </label>
                <input
                  type="number"
                  required
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                  placeholder="例如 500092"
                  className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[10.5px] font-semibold text-[#757E80]">
                  只读观摩密码 (Investor Password) *
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请填 Investor 只读密码"
                  className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[10.5px] font-semibold text-[#757E80]">
                  MT5 交易服务器 *
                </label>
                <div className="relative">
                  <Server className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#757E80]" />
                  <input
                    type="text"
                    required
                    value={server}
                    onChange={(e) => setServer(e.target.value)}
                    className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] py-1.5 pr-3 pl-8 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[10.5px] font-semibold text-[#757E80]">
                  策略显示名称
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如 GR Test 3 (Gold Breakout)"
                  className="w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[10.5px] font-semibold text-[#757E80]">
                  MT5 组别 (Group)
                </label>
                <input
                  type="text"
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                  className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10.5px] font-semibold text-[#757E80]">
                    默认周期
                  </label>
                  <select
                    value={timeframe}
                    onChange={(e) => setTimeframe(e.target.value)}
                    className="w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                  >
                    {['M5', 'M15', 'M30', 'H1', 'H4', 'D1'].map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10.5px] font-semibold text-[#757E80]">
                    策略标签
                  </label>
                  <input
                    type="text"
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                    className="w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <p className="text-[10.5px] text-[#757E80]">
                提交后无需重启服务，伦敦 MT5 桥接器 5 秒内自动登录同步全部成交与实时净值。
              </p>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#86D99F] px-4 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE4B1] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {submitting ? '正在写入伦敦同步池...' : '加入实盘监控池'}
              </button>
            </div>
          </form>
          )}
        </div>
      </div>
    </div>
  );
};
