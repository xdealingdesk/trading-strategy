import React, { useId, useMemo, useState } from 'react';
import { Lock, Plus } from 'lucide-react';
import type { AddMt5PoolAccountRequest, Mt5PoolAccountDto } from '../../types/quant';
import { CANDLE_TIMEFRAMES, DEFAULT_CANDLE_TF } from './monitorFormat';

interface Mt5PoolAddFormProps {
  accounts: Mt5PoolAccountDto[];
  /** usePoolActions().addAccount: resolves true on success, shows its own toasts. */
  onAdd: (request: AddMt5PoolAccountRequest) => Promise<boolean>;
}

const INPUT =
  'w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-1.5 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none';
const LABEL = 'mb-1 block text-[10.5px] font-semibold text-[#757E80]';
const LOGIN_PATTERN = /^\d{1,12}$/;

/**
 * Adds a read-only (Investor password) MT5 account to the pool. The password lives only in this form's
 * state: it is never logged or shown, and it is cleared after every submit, successful or not.
 */
export const Mt5PoolAddForm: React.FC<Mt5PoolAddFormProps> = ({ accounts, onAdd }) => {
  const id = useId();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [server, setServer] = useState('');
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [timeframe, setTimeframe] = useState<string>(DEFAULT_CANDLE_TF);
  const [tag, setTag] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [validation, setValidation] = useState<string | null>(null);

  // Servers already used in the pool are offered as suggestions; the server checks its own allowlist.
  const knownServers = useMemo(
    () => Array.from(new Set(accounts.map((a) => a.server).filter((s) => s.trim().length > 0))).sort(),
    [accounts],
  );
  const loginText = login.trim();
  const existing = LOGIN_PATTERN.test(loginText) ? accounts.find((a) => String(a.login) === loginText) : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const loginNumber = Number(loginText);
    if (!LOGIN_PATTERN.test(loginText) || loginNumber <= 0) {
      setValidation('MT5 账号须为 1–12 位数字。');
      return;
    }
    if (password.trim().length === 0) {
      setValidation('请填写只读密码（Investor 密码）。');
      return;
    }
    if (server.trim().length === 0) {
      setValidation('请填写 MT5 交易服务器名称。');
      return;
    }
    setValidation(null);
    setSubmitting(true);
    const request: AddMt5PoolAccountRequest = { login: loginNumber, password, server: server.trim(), timeframe };
    // Empty optional fields are left out: the server fills in its defaults.
    if (name.trim()) request.name = name.trim();
    if (group.trim()) request.group = group.trim();
    if (tag.trim()) request.tag = tag.trim();
    const ok = await onAdd(request);
    setPassword('');
    if (ok) {
      setLogin('');
      setServer('');
      setName('');
      setGroup('');
      setTag('');
      setTimeframe(DEFAULT_CANDLE_TF);
    }
    setSubmitting(false);
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate autoComplete="off" className="space-y-3 rounded-xl border border-[#22242A] bg-[#15161A] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-xs font-extrabold text-[#F0F5F5]">
          <Plus className="h-3.5 w-3.5 text-[#86D99F]" aria-hidden="true" /> 添加策略账户
        </h4>
        <span className="inline-flex items-center gap-1 text-[10.5px] text-[#C4CCCC]">
          <Lock className="h-3 w-3" aria-hidden="true" /> 只填写只读（Investor）密码，不要填写交易密码
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-login`} className={LABEL}>
            MT5 账号 *
          </label>
          <input
            id={`${id}-login`}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={12}
            required
            value={login}
            onChange={(e) => setLogin(e.target.value.replace(/\D/g, ''))}
            className={`font-mono-num ${INPUT}`}
          />
        </div>
        <div>
          <label htmlFor={`${id}-password`} className={LABEL}>
            只读密码（Investor）*
          </label>
          <input
            id={`${id}-password`}
            type="password"
            autoComplete="new-password"
            maxLength={64}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor={`${id}-server`} className={LABEL}>
            MT5 交易服务器 *
          </label>
          <input
            id={`${id}-server`}
            type="text"
            autoComplete="off"
            maxLength={128}
            required
            list={knownServers.length > 0 ? `${id}-servers` : undefined}
            value={server}
            onChange={(e) => setServer(e.target.value)}
            placeholder="须在服务端允许的服务器列表内"
            className={`font-mono-num ${INPUT}`}
          />
          {knownServers.length > 0 && (
            <datalist id={`${id}-servers`}>
              {knownServers.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          )}
        </div>
        <div>
          <label htmlFor={`${id}-name`} className={LABEL}>
            显示名称
          </label>
          <input
            id={`${id}-name`}
            type="text"
            maxLength={64}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="留空则使用服务端默认名称"
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor={`${id}-group`} className={LABEL}>
            分组
          </label>
          <input
            id={`${id}-group`}
            type="text"
            maxLength={64}
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            placeholder="留空则使用服务端默认分组"
            className={`font-mono-num ${INPUT}`}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor={`${id}-tf`} className={LABEL}>
              默认周期
            </label>
            <select id={`${id}-tf`} value={timeframe} onChange={(e) => setTimeframe(e.target.value)} className={INPUT}>
              {CANDLE_TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-tag`} className={LABEL}>
              标签
            </label>
            <input
              id={`${id}-tag`}
              type="text"
              maxLength={32}
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              placeholder="可留空"
              className={INPUT}
            />
          </div>
        </div>
      </div>

      {existing && (
        <p className="text-[11px] text-[#F2C366]">该账号已在账户池中：提交后将更新它的名称、分组、服务器、周期、标签，并替换保存的密码。</p>
      )}
      {validation && (
        <p role="alert" className="text-[11px] text-[#F26682]">
          {validation}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <p className="text-[10.5px] text-[#757E80]">提交后由服务端定时同步该账户的净值、持仓与成交。</p>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#86D99F] px-4 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE4B1] disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {submitting ? '正在提交…' : existing ? '更新账户' : '添加账户'}
        </button>
      </div>
    </form>
  );
};
