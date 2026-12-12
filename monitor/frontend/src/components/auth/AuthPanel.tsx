import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { getAuthClient } from '../../lib/supabase';
import { useToast } from '../ui/ToastProvider';

/** Supabase's default minimum. A stricter project setting is reported by the server and mapped below. */
const MIN_PASSWORD_LENGTH = 6;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type FormMode = 'signin' | 'forgot' | 'reset';

const FALLBACK_ERROR: Record<FormMode, string> = {
  signin: '登录失败，请稍后重试',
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

export const OwnerSignIn: React.FC = () => {
  const [reset, setReset] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const emailId = useId();
  const passId = useId();
  const switchMode = () => {
    setReset(!reset);
    setPassword('');
    setError(null);
    setInfo(null);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const client = getAuthClient();
    if (!client || busy) return;
    if (!EMAIL_RE.test(email.trim())) { setError('请输入有效的邮箱地址'); return; }
    setBusy(true);
    setInfo(null);
    setError(null);
    try {
      if (reset) {
        const result = await client.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
        if (result.error) throw result.error;
        setInfo('若邮箱可用于登录，重置链接将发送至该邮箱。');
      } else {
        const result = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (result.error) throw result.error;
      }
    } catch (err) {
      setError(authErrorMessage(err, reset ? 'forgot' : 'signin'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <h2 className="text-xl font-semibold text-white">{reset ? '找回密码' : '运营者登录'}</h2>
      <Message error={error} info={info} />
      <div>
        <label htmlFor={emailId} className="mb-1.5 block text-xs text-[#B5C0BD]">邮箱</label>
        <input id={emailId} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className={`h-11 ${INPUT}`} />
      </div>
      {!reset && <PasswordField id={passId} label="密码" value={password} onChange={setPassword} autoComplete="current-password"
        placeholder="输入密码" show={show} onToggleShow={() => setShow(!show)} heightClass="h-11"
        extra={<button type="button" onClick={switchMode} className="text-xs text-[#A8CBBC]">忘记密码</button>} />}
      <button disabled={busy} className="w-full rounded-lg bg-[#A8E0BB] px-4 py-3 text-sm font-bold text-[#0B2518] hover:bg-[#BAEBCB] disabled:opacity-50">
        {busy ? '处理中…' : reset ? '发送重置链接' : '进入管理台'}
      </button>
      {reset && <button type="button" onClick={switchMode} className="flex items-center gap-1 text-xs text-[#B3C1BA]"><ArrowLeft size={14} /> 返回登录</button>}
    </form>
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
