import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock, X } from 'lucide-react';
import { useAuth, type AuthIntent } from '../../auth/AuthContext';
import { useAllMarkets, useArenaConfig } from '../../hooks/useArenaData';
import { useZeroOvernight } from '../../hooks/useZeroOvernight';
import { fmtPct, fmtPrice, fmtUsd, pnlClass } from '../../lib/format';
import { getAuthClient } from '../../lib/supabase';
import { useWorkspace } from '../../workspace/WorkspaceContext';
import { QuoteSourceBadge } from '../ui/MarketBadges';
import { useToast } from '../ui/ToastProvider';

/** Supabase's default minimum. A stricter project setting is reported by the server and mapped below. */
const MIN_PASSWORD_LENGTH = 6;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type FormMode = AuthIntent | 'forgot' | 'reset';

const FALLBACK_ERROR: Record<FormMode, string> = {
  signin: '登录失败，请稍后重试',
  signup: '注册失败，请稍后重试',
  forgot: '发送失败，请稍后重试',
  reset: '修改密码失败，请稍后重试',
};

/** Maps auth-service errors to Chinese text. Raw provider messages are never shown. */
function authErrorMessage(err: unknown, mode: FormMode): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const lower = raw.toLowerCase();
  const status = typeof err === 'object' && err !== null && 'status' in err ? Number((err as { status: unknown }).status) : 0;
  if (lower.includes('invalid login credentials')) return '邮箱或密码错误';
  if (lower.includes('email not confirmed')) return '邮箱尚未验证，请先点击验证邮件中的链接';
  if (lower.includes('already registered') || lower.includes('already been registered')) return '该邮箱已注册，请直接登录';
  if (status === 429 || lower.includes('rate limit') || lower.includes('too many')) return '操作过于频繁，请稍后再试';
  const minLength = /at least (\d+) characters/.exec(lower);
  if (minLength) return `密码长度不足，至少需要 ${minLength[1]} 位`;
  if (lower.includes('weak') || lower.includes('pwned') || lower.includes('password should contain')) {
    return '密码强度不足，请使用更复杂的密码';
  }
  if (lower.includes('different from the old password') || lower.includes('same password')) return '新密码不能与当前密码相同';
  if (lower.includes('auth session missing') || lower.includes('session not found') || lower.includes('expired')) {
    return mode === 'reset' ? '重置链接已失效，请重新申请找回密码' : '登录状态已失效，请重新登录';
  }
  if (lower.includes('signup') && (lower.includes('disabled') || lower.includes('not allowed'))) return '当前未开放注册';
  if (lower.includes('failed to fetch') || lower.includes('network')) return '无法连接登录服务，请检查网络后重试';
  return FALLBACK_ERROR[mode];
}

const INPUT =
  'w-full rounded-lg border border-[#27272C] bg-[#141417] px-3.5 text-sm text-white placeholder-[#52525B] transition focus:border-white focus:outline-none';

const Message: React.FC<{ error: string | null; info: string | null }> = ({ error, info }) => (
  <>
    {error && (
      <div role="alert" className="mb-3 rounded-lg bg-[#2A1519] px-3 py-2 text-xs text-[#F26682]">
        {error}
      </div>
    )}
    {info && (
      <div role="status" className="mb-3 rounded-lg bg-[#132219] px-3 py-2 text-xs leading-relaxed text-[#86D99F]">
        {info}
      </div>
    )}
  </>
);

interface PasswordFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  placeholder: string;
  show: boolean;
  onToggleShow?: () => void;
  heightClass: string;
  extra?: React.ReactNode;
}

const PasswordField: React.FC<PasswordFieldProps> = ({
  id,
  label,
  value,
  onChange,
  autoComplete,
  placeholder,
  show,
  onToggleShow,
  heightClass,
  extra,
}) => (
  <div>
    <div className="mb-1.5 flex items-center justify-between">
      <label htmlFor={id} className="text-xs font-medium text-[#A1A1AA]">
        {label}
      </label>
      {extra}
    </div>
    <div className="relative">
      <input
        id={id}
        type={show ? 'text' : 'password'}
        required
        minLength={MIN_PASSWORD_LENGTH}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${heightClass} ${INPUT} ${onToggleShow ? 'pr-10' : ''}`}
      />
      {onToggleShow && (
        <button
          type="button"
          onClick={onToggleShow}
          aria-label={show ? '隐藏密码' : '显示密码'}
          className="absolute top-1/2 right-3 -translate-y-1/2 text-[#71717A] transition hover:text-white"
        >
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      )}
    </div>
  </div>
);

/**
 * E-mail / password form: sign in, sign up and "forgot password" (sends the reset e-mail; the new password
 * is set in PasswordRecoveryModal after the user follows the link). The dialog is closed by AuthContext
 * when the session starts.
 */
const AuthForm: React.FC<{ initialMode?: AuthIntent; compact?: boolean }> = ({ initialMode = 'signin', compact = false }) => {
  const [mode, setMode] = useState<FormMode>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const emailId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const height = compact ? 'h-10' : 'h-11';

  const switchMode = (next: FormMode) => {
    setMode(next);
    setErrorMsg(null);
    setInfoMsg(null);
    setPassword('');
    setConfirmPassword('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const client = getAuthClient();
    if (!client) {
      setErrorMsg('登录服务未配置，暂时无法登录或注册');
      return;
    }
    const cleanEmail = email.trim();
    if (!EMAIL_RE.test(cleanEmail)) {
      setErrorMsg('请输入有效的邮箱地址');
      return;
    }
    if (mode !== 'forgot' && password.length < MIN_PASSWORD_LENGTH) {
      setErrorMsg(`密码长度不少于 ${MIN_PASSWORD_LENGTH} 位`);
      return;
    }
    if (mode === 'signup' && password !== confirmPassword) {
      setErrorMsg('两次输入的密码不一致');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'forgot') {
        // The link brings the user back here; AuthContext detects the recovery session.
        const { error } = await client.auth.resetPasswordForEmail(cleanEmail, { redirectTo: window.location.origin });
        if (error) throw error;
        setInfoMsg('如果该邮箱已注册，重置密码的邮件已经发出。请点击邮件中的链接回到本站，再设置新密码。');
        return;
      }
      if (mode === 'signup') {
        const { data, error } = await client.auth.signUp({
          email: cleanEmail,
          password,
          options: { emailRedirectTo: window.location.origin },
        });
        if (error) throw error;
        if (!data.session) {
          setMode('signin');
          setPassword('');
          setConfirmPassword('');
          setInfoMsg('注册申请已提交。请前往邮箱点击验证链接，完成验证后再登录。');
        }
        return;
      }
      const { error } = await client.auth.signInWithPassword({ email: cleanEmail, password });
      if (error) throw error;
    } catch (err) {
      setErrorMsg(authErrorMessage(err, mode));
    } finally {
      setLoading(false);
    }
  };

  const emailField = (
    <div>
      <label htmlFor={emailId} className="mb-1.5 block text-xs font-medium text-[#A1A1AA]">
        邮箱
      </label>
      <input
        id={emailId}
        type="email"
        required
        autoComplete="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="请输入邮箱地址"
        className={`${height} ${INPUT}`}
      />
    </div>
  );

  if (mode === 'forgot') {
    return (
      <div>
        <button
          type="button"
          onClick={() => switchMode('signin')}
          className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#8E8E93] transition hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          返回登录
        </button>
        <h3 className="text-lg font-bold tracking-tight text-white">找回密码</h3>
        <p className="mt-1 mb-4 text-xs leading-relaxed text-[#7E7E86]">
          输入注册邮箱，我们会发送一封重置密码的邮件。点击邮件中的链接回到本站后即可设置新密码。
        </p>
        <Message error={errorMsg} info={infoMsg} />
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          {emailField}
          <button
            type="submit"
            disabled={loading}
            className={`${height} w-full rounded-full bg-white text-sm font-bold text-black transition hover:bg-[#E4E4E7] disabled:opacity-50`}
          >
            {loading ? '发送中…' : '发送重置邮件'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex items-center gap-6 border-b border-[#1F1F24]" role="tablist" aria-label="登录或注册">
        {(['signin', 'signup'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => switchMode(m)}
            className={`relative pb-2.5 text-base font-bold transition ${
              mode === m ? 'text-white' : 'text-[#71717A] hover:text-[#D4D4D8]'
            }`}
          >
            {m === 'signin' ? '登录' : '注册'}
            {mode === m && <span className="absolute right-0 bottom-0 left-0 h-[2px] rounded-full bg-white" />}
          </button>
        ))}
      </div>

      <Message error={errorMsg} info={infoMsg} />

      <form onSubmit={(e) => void handleSubmit(e)} className={compact ? 'space-y-3' : 'space-y-4'}>
        {emailField}
        <PasswordField
          id={passwordId}
          label="密码"
          value={password}
          onChange={setPassword}
          autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
          placeholder={mode === 'signup' ? `请设置至少 ${MIN_PASSWORD_LENGTH} 位密码` : '请输入密码'}
          show={showPassword}
          onToggleShow={() => setShowPassword((v) => !v)}
          heightClass={height}
          extra={
            mode === 'signin' ? (
              <button
                type="button"
                onClick={() => switchMode('forgot')}
                className="text-[11px] font-medium text-[#71717A] transition hover:text-white"
              >
                忘记密码？
              </button>
            ) : null
          }
        />
        {mode === 'signup' && (
          <PasswordField
            id={confirmId}
            label="确认密码"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            placeholder="请再次输入密码"
            show={showPassword}
            heightClass={height}
          />
        )}
        <button
          type="submit"
          disabled={loading}
          className={`${height} mt-1 w-full rounded-full bg-white text-sm font-bold text-black transition hover:bg-[#E4E4E7] disabled:cursor-not-allowed disabled:opacity-50`}
        >
          {loading ? '请稍候…' : mode === 'signin' ? '登录' : '创建账号'}
        </button>
        {mode === 'signup' && (
          <p className="text-[10.5px] leading-relaxed text-[#71717A]">
            注册即表示您知悉：本平台为 CFD 模拟盘，使用虚拟资金，成绩不代表实盘表现，不构成投资建议。
          </p>
        )}
      </form>
    </div>
  );
};

/** Homepage block for signed-out visitors: what the product really is, live tickers and the sign-in form. */
export const HomepageAuthHero: React.FC = () => {
  const { authConfigured } = useAuth();
  const { openSymbol } = useWorkspace();
  const { data: markets } = useAllMarkets();
  const { data: config } = useArenaConfig();
  const zeroOvernight = useZeroOvernight();
  const featured = (markets ?? []).slice(0, 4);

  const leverages = (config?.accountModes ?? []).map((m) => m.leverage).filter((l) => Number.isFinite(l) && l > 0);
  const facts: { value: string; label: string }[] = [];
  if (leverages.length > 0) {
    const min = Math.min(...leverages);
    const max = Math.max(...leverages);
    facts.push({ value: min === max ? `${min}x` : `${min}x – ${max}x`, label: '模拟账户杠杆' });
  }
  if (typeof config?.commissionPerLotPerSideUsd === 'number') {
    facts.push({ value: `${fmtUsd(config.commissionPerLotPerSideUsd)} / 手`, label: '模拟手续费（开仓、平仓各收一次）' });
  }
  if (zeroOvernight.known) facts.push({ value: zeroOvernight.cutoffLabel, label: '零过夜持仓自动平仓' });

  return (
    <section className="mb-3 overflow-hidden rounded-2xl border border-[#1E1E23] bg-[#000000]">
      <div className="grid grid-cols-1 items-center gap-6 p-6 lg:grid-cols-12 lg:p-8">
        <div className="space-y-5 lg:col-span-7">
          <div className="space-y-3">
            <span className="inline-flex rounded border border-[#F2C366]/50 bg-[#F2C366]/15 px-1.5 py-0.5 text-[11px] font-extrabold text-[#F2C366]">
              模拟盘 · 虚拟资金
            </span>
            <h1 className="text-3xl leading-tight font-black tracking-tight text-white sm:text-4xl">
              用虚拟资金练习
              <br />
              差价合约（CFD）交易
            </h1>
            <p className="max-w-xl text-sm leading-relaxed text-[#8E8E93]">
              按服务端报价模拟下单（每个品种都标注报价来源），查看策略账户与影子盘策略的公开表现，用模拟账户跟单，并参与模拟盘排行榜。模拟盘成绩不代表实盘表现，不构成投资建议。
            </p>
          </div>

          {featured.length > 0 && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {featured.map((m) => (
                <button
                  key={m.symbol}
                  type="button"
                  onClick={() => openSymbol(m.symbol)}
                  className="group rounded-xl border border-[#1E1E24] bg-[#0B0B0D] px-3 py-2.5 text-left transition hover:border-[#3A3A44]"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-bold text-[#E4E4E7] group-hover:text-white">{m.symbol}</span>
                    <span className={`font-mono-num text-[10.5px] font-semibold ${pnlClass(m.change24hPct)}`}>
                      {fmtPct(m.change24hPct)}
                    </span>
                  </div>
                  <div className="font-mono-num mt-1 text-sm font-extrabold text-white">{fmtPrice(m.mid, m.digits)}</div>
                  <QuoteSourceBadge source={m.quoteSource} className="mt-1.5" />
                </button>
              ))}
            </div>
          )}

          {facts.length > 0 && (
            <div className="flex flex-wrap items-center gap-6 pt-1 text-xs text-[#71717A]">
              {facts.map((f, i) => (
                <React.Fragment key={f.label}>
                  {i > 0 && <div className="h-7 w-px bg-[#1E1E24]" />}
                  <div>
                    <div className="font-mono-num text-base font-bold text-white">{f.value}</div>
                    <div className="mt-0.5">{f.label}</div>
                  </div>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5">
          <div className="mx-auto max-w-[400px] rounded-2xl border border-[#222228] bg-[#0B0B0D] p-6">
            {authConfigured ? (
              <AuthForm initialMode="signin" compact />
            ) : (
              <p className="text-xs leading-relaxed text-[#8E8E93]">登录服务未配置，当前仅可浏览行情，无法登录与交易。</p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};

/** Sign-in / sign-up dialog, opened through useAuth().openAuth(). */
export const AuthModal: React.FC = () => {
  const { authModal, closeAuth } = useAuth();
  const open = authModal.open;

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAuth();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, closeAuth]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeAuth();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={authModal.mode === 'signup' ? '注册' : '登录'}
        className="relative grid w-full max-w-[760px] grid-cols-1 overflow-hidden rounded-2xl border border-[#24242A] bg-[#0B0B0D] shadow-2xl md:grid-cols-12"
      >
        <button
          type="button"
          onClick={closeAuth}
          aria-label="关闭"
          className="absolute top-4 right-4 z-10 rounded-full p-1.5 text-[#71717A] transition hover:bg-[#1E1E24] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="hidden flex-col justify-between bg-[#000000] p-8 md:col-span-5 md:flex">
          <div className="flex items-center gap-2">
            <span className="font-mono-num flex h-8 w-8 items-center justify-center rounded-lg bg-white text-xs font-black text-black">
              TX
            </span>
            <span className="text-base font-black tracking-tight text-white">Trading X</span>
          </div>
          <div className="space-y-3">
            <h2 className="text-2xl leading-snug font-black tracking-tight text-white">
              CFD 模拟盘
              <br />
              交易与策略监控
            </h2>
            <p className="text-xs leading-relaxed text-[#71717A]">
              登录后可以用模拟账户下单、模拟跟单，查看策略账户的公开表现，并参与模拟盘排行榜。
            </p>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-[#52525B]">
            <Lock className="h-3.5 w-3.5" />
            <span>模拟盘使用虚拟资金，不涉及真实资金交易</span>
          </div>
        </div>

        <div className="p-7 md:col-span-7 md:p-8">
          <div className="mb-4 flex items-center gap-2 md:hidden">
            <span className="font-mono-num flex h-7 w-7 items-center justify-center rounded-lg bg-white text-xs font-black text-black">
              TX
            </span>
            <span className="text-sm font-black text-white">Trading X</span>
          </div>
          <AuthForm key={authModal.mode} initialMode={authModal.mode} />
        </div>
      </div>
    </div>
  );
};

/** Shown instead of a section that needs an account. */
export const ProtectedSectionPrompt: React.FC<{ title: string; description: string }> = ({ title, description }) => {
  const { openAuth, authConfigured } = useAuth();
  return (
    <div className="flex min-h-[420px] flex-col items-center justify-center rounded-2xl border border-[#1E1E24] bg-[#0B0B0D] px-6 py-12 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-[#27272C] bg-[#141417]">
        <Lock className="h-5 w-5 text-white" />
      </div>
      <h3 className="text-lg font-bold text-white">{title}</h3>
      <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[#71717A]">{description}</p>
      {authConfigured ? (
        <div className="mt-6 flex items-center gap-3">
          <button
            type="button"
            onClick={() => openAuth('signin')}
            className="h-9 rounded-full bg-white px-6 text-xs font-bold text-black transition hover:bg-[#E4E4E7]"
          >
            立即登录
          </button>
          <button
            type="button"
            onClick={() => openAuth('signup')}
            className="h-9 rounded-full border border-[#2E2E35] bg-transparent px-6 text-xs font-bold text-white transition hover:border-white"
          >
            注册账号
          </button>
        </div>
      ) : (
        <p className="mt-6 text-[11px] text-[#F2C366]">登录服务未配置，暂时无法登录。</p>
      )}
    </div>
  );
};

/**
 * "Set a new password" step of the reset flow. AuthContext raises `passwordRecovery` when the user arrives
 * through the reset e-mail link (Supabase PASSWORD_RECOVERY session).
 */
export const PasswordRecoveryModal: React.FC = () => {
  const { passwordRecovery, finishPasswordRecovery } = useAuth();
  if (!passwordRecovery) return null;
  return <PasswordRecoveryForm onDone={finishPasswordRecovery} />;
};

const PasswordRecoveryForm: React.FC<{ onDone: () => void }> = ({ onDone }) => {
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const titleId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    containerRef.current?.querySelector('input')?.focus();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setErrorMsg(`密码长度不少于 ${MIN_PASSWORD_LENGTH} 位`);
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('两次输入的密码不一致');
      return;
    }
    const client = getAuthClient();
    if (!client) {
      setErrorMsg('登录服务未配置，无法修改密码');
      return;
    }
    setLoading(true);
    try {
      const { error } = await client.auth.updateUser({ password });
      if (error) throw error;
      setPassword('');
      setConfirmPassword('');
      toast.success('密码已更新，下次请使用新密码登录');
      onDone();
    } catch (err) {
      setErrorMsg(authErrorMessage(err, 'reset'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-sm rounded-2xl border border-[#24242A] bg-[#0B0B0D] p-6 shadow-2xl"
      >
        <div className="mb-1 flex items-center gap-2">
          <KeyRound className="h-4.5 w-4.5 text-white" />
          <h2 id={titleId} className="text-base font-bold text-white">
            设置新密码
          </h2>
        </div>
        <p className="mb-4 text-xs leading-relaxed text-[#7E7E86]">您通过重置密码邮件回到了本站，请为账号设置一个新密码。</p>
        <Message error={errorMsg} info={null} />
        <form onSubmit={(e) => void submit(e)} className="space-y-3.5">
          <PasswordField
            id={passwordId}
            label="新密码"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            placeholder={`至少 ${MIN_PASSWORD_LENGTH} 位`}
            show={show}
            onToggleShow={() => setShow((v) => !v)}
            heightClass="h-10"
          />
          <PasswordField
            id={confirmId}
            label="确认新密码"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            placeholder="请再次输入新密码"
            show={show}
            heightClass="h-10"
          />
          <button
            type="submit"
            disabled={loading}
            className="h-10 w-full rounded-full bg-white text-sm font-bold text-black transition hover:bg-[#E4E4E7] disabled:opacity-50"
          >
            {loading ? '保存中…' : '保存新密码'}
          </button>
          <button
            type="button"
            onClick={onDone}
            disabled={loading}
            className="h-9 w-full rounded-full text-xs font-semibold text-[#8E8E93] transition hover:text-white"
          >
            稍后再设置
          </button>
        </form>
      </div>
    </div>
  );
};
