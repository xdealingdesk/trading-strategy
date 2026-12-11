import React, { useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Lock, X } from 'lucide-react';
import { getAuthClient } from '../lib/supabase';
import type { CfdMarketTickerDto } from '../types/arena';
import { fmtPct, fmtPrice } from '../lib/format';

export type AuthIntent = 'signin' | 'signup';

interface AuthFormProps {
  initialMode?: AuthIntent;
  compact?: boolean;
  onSuccess?: () => void;
}

/**
 * Pure OKX-inspired minimalist email/password authentication form.
 * Strictly zero internal service/stack names, zero dev banners, zero cluttered tabs.
 */
export const OkxAuthForm: React.FC<AuthFormProps> = ({
  initialMode = 'signin',
  compact = false,
  onSuccess,
}) => {
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const switchMode = (next: 'signin' | 'signup' | 'forgot') => {
    setMode(next);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const client = getAuthClient();
    if (!client) {
      setErrorMsg('认证服务暂不可用，请稍后重试。');
      return;
    }

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg('请输入邮箱地址');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'forgot') {
        const { error } = await client.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: window.location.origin,
        });
        if (error) throw error;
        setInfoMsg('重置链接已发送至您的邮箱，请注意查收。');
        return;
      }

      if (password.length < 6) {
        setErrorMsg('密码长度不少于 6 位');
        return;
      }

      if (mode === 'signup') {
        if (password !== confirmPassword) {
          setErrorMsg('两次输入的密码不一致');
          return;
        }
        const { data, error } = await client.auth.signUp({
          email: cleanEmail,
          password,
          options: { emailRedirectTo: window.location.origin },
        });
        if (error) throw error;
        if (data.session) {
          onSuccess?.();
        } else {
          setInfoMsg('注册成功，请前往邮箱完成验证后登录。');
          setMode('signin');
          setPassword('');
          setConfirmPassword('');
        }
        return;
      }

      const { error } = await client.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (error) throw error;
      onSuccess?.();
    } catch (err) {
      const raw = err instanceof Error ? err.message : '';
      const lower = raw.toLowerCase();
      if (lower.includes('invalid login credentials')) {
        setErrorMsg('邮箱或密码错误，请重新输入');
      } else if (lower.includes('email not confirmed')) {
        setErrorMsg('邮箱尚未完成验证，请先查收验证邮件');
      } else if (lower.includes('already registered')) {
        setErrorMsg('该邮箱已注册，请直接登录');
      } else if (lower.includes('rate limit')) {
        setErrorMsg('操作过于频繁，请稍后再试');
      } else {
        setErrorMsg('登录失败，请检查账号信息后重试');
      }
    } finally {
      setLoading(false);
    }
  };

  if (mode === 'forgot') {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => switchMode('signin')}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8E8E93] transition hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          返回登录
        </button>

        <div>
          <h3 className="text-lg font-bold tracking-tight text-white">找回密码</h3>
          <p className="mt-1 text-xs text-[#7E7E86]">
            输入您的注册邮箱，我们将发送安全重置链接。
          </p>
        </div>

        {errorMsg && (
          <div className="rounded-lg bg-[#2A1519] px-3 py-2 text-xs text-[#F26682]">{errorMsg}</div>
        )}
        {infoMsg && (
          <div className="rounded-lg bg-[#132219] px-3 py-2 text-xs text-[#86D99F]">{infoMsg}</div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#A1A1AA]">邮箱</label>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="请输入邮箱地址"
              className="h-10 w-full rounded-lg border border-[#27272C] bg-[#141417] px-3.5 text-sm text-white placeholder-[#52525B] transition focus:border-white focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="h-10 w-full rounded-full bg-white text-sm font-bold text-black transition hover:bg-[#E4E4E7] disabled:opacity-50"
          >
            {loading ? '发送中...' : '发送重置邮件'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div>
      {/* OKX-style minimalist 2-tab underlined switcher */}
      <div className="mb-4 flex items-center gap-6 border-b border-[#1F1F24]">
        <button
          type="button"
          onClick={() => switchMode('signin')}
          className={`relative pb-2.5 text-base font-bold transition ${
            mode === 'signin' ? 'text-white' : 'text-[#71717A] hover:text-[#D4D4D8]'
          }`}
        >
          登录
          {mode === 'signin' && (
            <span className="absolute right-0 bottom-0 left-0 h-[2px] rounded-full bg-white" />
          )}
        </button>

        <button
          type="button"
          onClick={() => switchMode('signup')}
          className={`relative pb-2.5 text-base font-bold transition ${
            mode === 'signup' ? 'text-white' : 'text-[#71717A] hover:text-[#D4D4D8]'
          }`}
        >
          注册
          {mode === 'signup' && (
            <span className="absolute right-0 bottom-0 left-0 h-[2px] rounded-full bg-white" />
          )}
        </button>
      </div>

      {errorMsg && (
        <div className="mb-3 rounded-lg bg-[#2A1519] px-3 py-2 text-xs text-[#F26682]">{errorMsg}</div>
      )}
      {infoMsg && (
        <div className="mb-3 rounded-lg bg-[#132219] px-3 py-2 text-xs text-[#86D99F]">{infoMsg}</div>
      )}

      <form onSubmit={handleSubmit} className={compact ? 'space-y-3' : 'space-y-4'}>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-[#A1A1AA]">邮箱</label>
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="请输入邮箱地址"
            className={`${compact ? 'h-10' : 'h-11'} w-full rounded-lg border border-[#27272C] bg-[#141417] px-3.5 text-sm text-white placeholder-[#52525B] transition focus:border-white focus:outline-none`}
          />
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label className="text-xs font-medium text-[#A1A1AA]">密码</label>
            {mode === 'signin' && (
              <button
                type="button"
                onClick={() => switchMode('forgot')}
                className="text-[11px] font-medium text-[#71717A] transition hover:text-white"
              >
                忘记密码？
              </button>
            )}
          </div>
          <div className="relative">
            <input
              type={showPassword ? 'text' : 'password'}
              required
              minLength={6}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'signup' ? '请设置至少 6 位密码' : '请输入密码'}
              className={`${compact ? 'h-10' : 'h-11'} w-full rounded-lg border border-[#27272C] bg-[#141417] pr-10 pl-3.5 text-sm text-white placeholder-[#52525B] transition focus:border-white focus:outline-none`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              tabIndex={-1}
              className="absolute top-1/2 right-3 -translate-y-1/2 text-[#71717A] transition hover:text-white"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {mode === 'signup' && (
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#A1A1AA]">确认密码</label>
            <input
              type={showPassword ? 'text' : 'password'}
              required
              minLength={6}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="请再次输入密码"
              className={`${compact ? 'h-10' : 'h-11'} w-full rounded-lg border border-[#27272C] bg-[#141417] px-3.5 text-sm text-white placeholder-[#52525B] transition focus:border-white focus:outline-none`}
            />
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className={`${compact ? 'h-10' : 'h-11'} mt-1 w-full rounded-full bg-white text-sm font-bold text-black transition hover:bg-[#E4E4E7] disabled:cursor-not-allowed disabled:opacity-50`}
        >
          {loading ? '请稍候...' : mode === 'signin' ? '登录' : '创建账号'}
        </button>
      </form>
    </div>
  );
};

interface HomepageAuthHeroProps {
  markets: CfdMarketTickerDto[];
  onSelectSymbol: (symbol: string) => void;
  onSuccess: () => void;
}

/**
 * OKX-style homepage hero with embedded minimalist Login/Signup panel directly on the homepage.
 * Disappears automatically once signed in.
 */
export const HomepageAuthHero: React.FC<HomepageAuthHeroProps> = ({
  markets,
  onSelectSymbol,
  onSuccess,
}) => {
  const featured = markets.slice(0, 4);

  return (
    <section className="mb-3 overflow-hidden rounded-2xl border border-[#1E1E23] bg-[#000000]">
      <div className="grid grid-cols-1 items-center gap-6 p-6 lg:grid-cols-12 lg:p-8">
        {/* Left Editorial Column (OKX-style high-contrast typography + live tickers) */}
        <div className="space-y-5 lg:col-span-7">
          <div className="space-y-3">
            <h1 className="text-3xl font-black tracking-tight text-white sm:text-4xl lg:text-[42px] lg:leading-[1.12]">
              更快、更稳，
              <br />
              专业级多资产量化交易平台
            </h1>
            <p className="max-w-xl text-sm leading-relaxed text-[#8E8E93]">
              实时覆盖黄金、白银、全球股指与主流外汇，集成多策略实时监控、一键跟单与零隔夜仓息风控体系。
            </p>
          </div>

          {/* Live Ticker Pills */}
          {featured.length > 0 && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {featured.map((m) => {
                const pos = m.change24hPct >= 0;
                return (
                  <button
                    key={m.symbol}
                    type="button"
                    onClick={() => onSelectSymbol(m.symbol)}
                    className="group rounded-xl border border-[#1E1E24] bg-[#0B0B0D] px-3 py-2.5 text-left transition hover:border-[#3A3A44]"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-bold text-[#E4E4E7] group-hover:text-white">
                        {m.symbol}
                      </span>
                      <span
                        className={`font-mono-num text-[10.5px] font-semibold ${
                          pos ? 'text-[#86D99F]' : 'text-[#F26682]'
                        }`}
                      >
                        {fmtPct(m.change24hPct)}
                      </span>
                    </div>
                    <div className="font-mono-num mt-1 text-sm font-extrabold text-white">
                      {fmtPrice(m.mid, m.symbol)}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Clean 3-column Trust Strip */}
          <div className="flex flex-wrap items-center gap-6 pt-1 text-xs text-[#71717A]">
            <div>
              <div className="font-mono-num text-base font-bold text-white">&lt; 5ms</div>
              <div className="mt-0.5">伦敦撮合延迟</div>
            </div>
            <div className="h-7 w-px bg-[#1E1E24]" />
            <div>
              <div className="font-mono-num text-base font-bold text-white">0.00</div>
              <div className="mt-0.5">日内零隔夜仓息</div>
            </div>
            <div className="h-7 w-px bg-[#1E1E24]" />
            <div>
              <div className="font-mono-num text-base font-bold text-white">24/7</div>
              <div className="mt-0.5">策略实时风控</div>
            </div>
          </div>
        </div>

        {/* Right Embedded OKX Login / Sign-up Card */}
        <div className="lg:col-span-5">
          <div className="mx-auto max-w-[400px] rounded-2xl border border-[#222228] bg-[#0B0B0D] p-6">
            <OkxAuthForm initialMode="signin" compact onSuccess={onSuccess} />
          </div>
        </div>
      </div>
    </section>
  );
};

interface AuthModalProps {
  open: boolean;
  initialMode: AuthIntent;
  onClose: () => void;
  onSuccess: () => void;
}

/**
 * OKX-style split-panel authentication modal for top-bar Log in / Sign up & protected actions.
 */
export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  initialMode,
  onClose,
  onSuccess,
}) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="relative grid w-full max-w-[760px] grid-cols-1 overflow-hidden rounded-2xl border border-[#24242A] bg-[#0B0B0D] shadow-2xl md:grid-cols-12"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 z-10 rounded-full p-1.5 text-[#71717A] transition hover:bg-[#1E1E24] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Left Brand Panel (OKX pure black minimalist graphic side) */}
        <div className="hidden flex-col justify-between bg-[#000000] p-8 md:col-span-5 md:flex">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white font-mono-num text-xs font-black text-black">
              TX
            </span>
            <span className="text-base font-black tracking-tight text-white">Trading X</span>
          </div>

          <div className="space-y-3">
            <h2 className="text-2xl font-black leading-snug tracking-tight text-white">
              开启专业量化
              <br />
              交易体验
            </h2>
            <p className="text-xs leading-relaxed text-[#71717A]">
              登录后即可实时查看实盘策略组合、K 线逐笔复盘、智能跟单与资产分析。
            </p>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[#52525B]">
            <Lock className="h-3.5 w-3.5" />
            <span>端到端加密连接保护您的账户安全</span>
          </div>
        </div>

        {/* Right Form Panel */}
        <div className="p-7 md:col-span-7 md:p-8">
          <div className="mb-4 flex items-center gap-2 md:hidden">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white font-mono-num text-xs font-black text-black">
              TX
            </span>
            <span className="text-sm font-black text-white">Trading X</span>
          </div>
          <OkxAuthForm
            key={initialMode}
            initialMode={initialMode}
            onSuccess={() => {
              onSuccess();
              onClose();
            }}
          />
        </div>
      </div>
    </div>
  );
};

interface ProtectedPromptProps {
  title: string;
  description: string;
  onLogin: () => void;
  onSignup: () => void;
}

export const ProtectedSectionPrompt: React.FC<ProtectedPromptProps> = ({
  title,
  description,
  onLogin,
  onSignup,
}) => (
  <div className="flex min-h-[420px] flex-col items-center justify-center rounded-2xl border border-[#1E1E24] bg-[#0B0B0D] px-6 py-12 text-center">
    <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-[#27272C] bg-[#141417]">
      <Lock className="h-5 w-5 text-white" />
    </div>
    <h3 className="text-lg font-bold text-white">{title}</h3>
    <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[#71717A]">{description}</p>
    <div className="mt-6 flex items-center gap-3">
      <button
        type="button"
        onClick={onLogin}
        className="h-9 rounded-full bg-white px-6 text-xs font-bold text-black transition hover:bg-[#E4E4E7]"
      >
        立即登录
      </button>
      <button
        type="button"
        onClick={onSignup}
        className="h-9 rounded-full border border-[#2E2E35] bg-transparent px-6 text-xs font-bold text-white transition hover:border-white"
      >
        注册账号
      </button>
    </div>
  </div>
);
