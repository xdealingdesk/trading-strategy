import React, { useState } from 'react';
import {
  ArrowRight,
  ExternalLink,
  KeyRound,
  Lock,
  Mail,
  Radio,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  getConfiguredSupabasePublishableKey,
  getSupabaseClient,
  isPublishableKeyFromEnv,
  saveLocalSupabasePublishableKey,
  SUPABASE_PROJECT_REF,
  SUPABASE_PROJECT_URL,
} from '../lib/supabase';

interface SupabaseAuthGateProps {
  requireStrictAuth: boolean;
  onSkipPreview?: () => void;
  onAuthenticated: () => void;
}

export const SupabaseAuthGate: React.FC<SupabaseAuthGateProps> = ({
  requireStrictAuth,
  onSkipPreview,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'signin' | 'signup' | 'reset'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [publishableKeyInput, setPublishableKeyInput] = useState(
    () => getConfiguredSupabasePublishableKey(),
  );
  const [keyConfigured, setKeyConfigured] = useState(
    () => Boolean(getConfiguredSupabasePublishableKey()),
  );
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const handleSavePublishableKey = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = publishableKeyInput.trim();
    if (!cleaned) return;
    if (cleaned.startsWith('sb_secret_') || cleaned.includes('service_role')) {
      setErrorMsg('安全拦截：前端绝不可填入 Secret / service_role Key，请粘贴 sb_publishable_ 开头的公开 Publishable Key。');
      return;
    }
    saveLocalSupabasePublishableKey(cleaned);
    setKeyConfigured(true);
    setErrorMsg(null);
    setInfoMsg('已连接 Supabase 项目 lpbkwfywwwyfbxinkuxd，现在可以使用邮箱密码登录或注册。');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const supabase = getSupabaseClient();
    if (!supabase) {
      setErrorMsg('请先粘贴该 Supabase 项目的 Publishable Key (sb_publishable_...) 以激活登录认证。');
      return;
    }

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg('请输入有效邮箱地址。');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'reset') {
        const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: window.location.origin,
        });
        if (error) throw error;
        setInfoMsg('密码重置邮件已发送，请查收邮箱中的重置链接。');
        return;
      }

      if (password.length < 6) {
        setErrorMsg('密码长度至少为 6 位。');
        return;
      }

      if (mode === 'signup') {
        if (password !== confirmPwd) {
          setErrorMsg('两次输入的密码不一致。');
          return;
        }
        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            emailRedirectTo: window.location.origin,
          },
        });
        if (error) throw error;
        if (data.session) {
          onAuthenticated();
        } else {
          setInfoMsg('注册成功！请前往邮箱点击验证链接，或关闭邮箱确认后直接登录。');
          setMode('signin');
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (error) throw error;
        onAuthenticated();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '认证失败，请重试';
      if (msg.toLowerCase().includes('invalid login credentials')) {
        setErrorMsg('邮箱或密码不正确，请检查后重试。');
      } else if (msg.toLowerCase().includes('email not confirmed')) {
        setErrorMsg('该邮箱尚未完成验证，请先查收 Supabase 验证邮件。');
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-[#0C0C0F] px-4 py-8 text-[#F0F5F5]">
      {/* Subtle obsidian emerald ambient glow */}
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[420px] w-[720px] -translate-x-1/2 rounded-full bg-[#86D99F]/[0.06] blur-[120px]" />

      <div className="relative z-10 w-full max-w-[440px]">
        {/* Brand Header */}
        <div className="mb-6 text-center">
          <div className="mb-3 inline-flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#86D99F] font-mono-num text-base font-black text-[#0C0C0F] shadow-[0_0_24px_rgba(134,217,159,0.45)]">
              TX
            </span>
            <div className="text-left">
              <div className="text-xl font-black tracking-tight text-[#F0F5F5]">Trading X</div>
              <div className="font-mono-num text-[10.5px] font-semibold text-[#86D99F]">
                MT5 MANAGER · LONDON INSTITUTIONAL DESK
              </div>
            </div>
          </div>

          <div className="mt-2 inline-flex flex-wrap items-center justify-center gap-2 text-[11px] text-[#757E80]">
            <span className="inline-flex items-center gap-1 rounded-full border border-[#22242A] bg-[#15161A] px-2.5 py-0.5 text-[#C4CCCC]">
              <Radio className="h-3 w-3 text-[#86D99F]" />
              GoldenRiver · GR\Test\STP_TEST
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#22242A] bg-[#15161A] px-2.5 py-0.5 font-mono-num text-[#C4CCCC]">
              <ShieldCheck className="h-3 w-3 text-[#86D99F]" />
              Supabase Auth
            </span>
          </div>
        </div>

        {/* Main Obsidian Card */}
        <div className="rounded-2xl border border-[#22242A] bg-[#111214] p-6 shadow-2xl">
          {/* Mode Tabs */}
          <div className="mb-5 grid grid-cols-3 gap-1 rounded-xl border border-[#22242A] bg-[#0C0C0F] p-1 text-xs font-bold">
            {[
              { id: 'signin', label: '账号登录' },
              { id: 'signup', label: '注册账号' },
              { id: 'reset', label: '重置密码' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setMode(t.id as typeof mode);
                  setErrorMsg(null);
                  setInfoMsg(null);
                }}
                className={`rounded-lg py-1.5 transition ${
                  mode === t.id
                    ? 'bg-[#22242A] text-[#86D99F]'
                    : 'text-[#757E80] hover:text-[#F0F5F5]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Publishable Key Bootstrap Banner if not baked into Netlify build yet */}
          {!keyConfigured && (
            <form
              onSubmit={handleSavePublishableKey}
              className="mb-4 space-y-2.5 rounded-xl border border-[#F2C366]/35 bg-[#1B170F] p-3.5"
            >
              <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#F2C366]">
                <span className="inline-flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5" />
                  需配置 Supabase Publishable Key
                </span>
                <a
                  href={`https://supabase.com/dashboard/project/${SUPABASE_PROJECT_REF}/settings/api-keys`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[10.5px] underline hover:text-white"
                >
                  获取 Key <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <p className="text-[11px] leading-relaxed text-[#C4CCCC]">
                已绑定您的新项目{' '}
                <code className="font-mono-num text-[#86D99F]">{SUPABASE_PROJECT_REF}</code>
                。请粘贴公开的 <code className="font-mono-num">sb_publishable_...</code> Key
                激活登录（或直接发给助手写入 Netlify 环境变量全局生效）：
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={publishableKeyInput}
                  onChange={(e) => setPublishableKeyInput(e.target.value)}
                  placeholder="sb_publishable_..."
                  className="font-mono-num min-w-0 flex-1 rounded-lg border border-[#323540] bg-[#0C0C0F] px-2.5 py-1.5 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
                />
                <button
                  type="submit"
                  className="shrink-0 rounded-lg bg-[#F2C366] px-3 py-1.5 text-xs font-extrabold text-[#0C0C0F] hover:bg-[#f6d285]"
                >
                  连接
                </button>
              </div>
            </form>
          )}

          {errorMsg && (
            <div className="mb-4 rounded-xl border border-[#F26682]/45 bg-[#231418] px-3.5 py-2.5 text-xs font-semibold text-[#F26682]">
              {errorMsg}
            </div>
          )}

          {infoMsg && (
            <div className="mb-4 rounded-xl border border-[#86D99F]/45 bg-[#122019] px-3.5 py-2.5 text-xs font-semibold text-[#86D99F]">
              {infoMsg}
            </div>
          )}

          {/* Email / Password Form */}
          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label className="mb-1.5 block text-[11px] font-semibold text-[#C4CCCC]">
                邮箱地址
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#757E80]" />
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="w-full rounded-xl border border-[#262932] bg-[#0C0C0F] py-2.5 pr-3 pl-9 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
                />
              </div>
            </div>

            {mode !== 'reset' && (
              <div>
                <label className="mb-1.5 block text-[11px] font-semibold text-[#C4CCCC]">
                  登录密码
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#757E80]" />
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="至少 6 位字符"
                    className="w-full rounded-xl border border-[#262932] bg-[#0C0C0F] py-2.5 pr-3 pl-9 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
                  />
                </div>
              </div>
            )}

            {mode === 'signup' && (
              <div>
                <label className="mb-1.5 block text-[11px] font-semibold text-[#C4CCCC]">
                  确认密码
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#757E80]" />
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPwd}
                    onChange={(e) => setConfirmPwd(e.target.value)}
                    placeholder="再次输入密码"
                    className="w-full rounded-xl border border-[#262932] bg-[#0C0C0F] py-2.5 pr-3 pl-9 text-xs text-[#F0F5F5] placeholder-[#5D6466] focus:border-[#86D99F] focus:outline-none"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !keyConfigured}
              className="mt-1 flex w-full items-center justify-center gap-2 rounded-xl bg-[#86D99F] py-2.5 text-xs font-black text-[#0C0C0F] shadow-[0_0_20px_rgba(134,217,159,0.28)] transition hover:bg-[#9BE4B1] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <span>
                {loading
                  ? '正在通过 Supabase 验证...'
                  : mode === 'signin'
                    ? '登录 Trading X 实盘终端'
                    : mode === 'signup'
                      ? '创建 Supabase 交易员账号'
                      : '发送密码重置邮件'}
              </span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          {/* Footer metadata + temporary preview option when strict backend auth not yet enabled */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[#1E2027] pt-3.5 text-[10.5px] text-[#757E80]">
            <span className="font-mono-num truncate">
              {SUPABASE_PROJECT_URL.replace('https://', '')}
            </span>
            {!isPublishableKeyFromEnv() && keyConfigured && (
              <button
                type="button"
                onClick={() => {
                  saveLocalSupabasePublishableKey('');
                  setKeyConfigured(false);
                  setPublishableKeyInput('');
                }}
                className="text-[#757E80] underline hover:text-[#F2C366]"
              >
                更换 Key
              </button>
            )}
          </div>

          {!requireStrictAuth && onSkipPreview && (
            <button
              type="button"
              onClick={onSkipPreview}
              className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#252830] bg-[#15161A] py-2 text-[11px] font-bold text-[#C4CCCC] transition hover:border-[#86D99F]/60 hover:text-white"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#86D99F]" />
              暂不登录 · 先进入伦敦 MT5 监控台
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
