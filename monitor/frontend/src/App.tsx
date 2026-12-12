import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, BookOpen, Layers3, LayoutDashboard, LockKeyhole, LogOut } from 'lucide-react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { OwnerSignIn, PasswordRecoveryModal } from './components/auth/AuthPanel';
import { BacktestArchive } from './components/library/BacktestArchive';
import { PortfolioWorkspace } from './components/operator/PortfolioWorkspace';
import { ResearchCompare } from './components/operator/ResearchCompare';
import { LoadingBlock } from './components/ui/QueryState';
import { ToastProvider } from './components/ui/ToastProvider';
import { createTradeBook } from './lib/operatorStream';

type Page = 'portfolio' | 'research';
function readRoute() {
  const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
  const magic = params.get('magic');
  return { page: (params.get('view') === 'research' ? 'research' : 'portfolio') as Page,
    magic: magic && /^\d+$/.test(magic) && Number.isSafeInteger(Number(magic)) ? Number(magic) : null };
}

function OperatorShell() {
  const auth = useAuth();
  const tradeBook = useMemo(createTradeBook, [auth.userId]);
  const [route, setRoute] = useState(readRoute);
  const operator = auth.ready && auth.isAdmin && auth.user != null && auth.me?.authenticated === true &&
    auth.me.authMode === 'supabase' && auth.me.userId === auth.user.id && !auth.roleUnavailable && !auth.serverRejectedSession;
  useEffect(() => {
    const restore = () => setRoute(readRoute());
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  function navigate(page: Page, magic: number | null = null) {
    if (route.page === page && route.magic === magic) return;
    const params = new URLSearchParams();
    if (page === 'research') params.set('view', page);
    if (magic !== null) params.set('magic', String(magic));
    window.history.pushState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`);
    setRoute({ page, magic });
    window.scrollTo({ top: 0 });
  }
  const research = (magic: number) => navigate('research', magic);

  return <div className="op-shell">
    <a className="op-skip" href="#main-content">跳到主要内容</a>
    <header className="op-header"><div className="op-header-inner">
      <button type="button" className="op-brand" onClick={() => navigate('portfolio')} aria-label="Trading X 策略管理台首页">
        <span className="op-brand-mark"><Layers3 size={22} strokeWidth={2.2} /></span><b>Trading X</b><span className="op-brand-label">策略管理</span>
      </button>
      <nav aria-label="主导航">
        <button type="button" aria-current={route.page === 'portfolio' ? 'page' : undefined} onClick={() => navigate('portfolio')}><LayoutDashboard size={16} /> 组合总览</button>
        <button type="button" aria-current={route.page === 'research' ? 'page' : undefined} onClick={() => navigate('research')}><BookOpen size={16} /> 回测档案</button>
      </nav>
      {auth.user ? <button type="button" className="op-account" onClick={() => void auth.signOut()}><LogOut size={15} /> 退出</button>
        : route.page === 'research' && <button type="button" className="op-account" onClick={() => navigate('portfolio')}><LockKeyhole size={15} /> 运营者入口</button>}
    </div></header>
    <main id="main-content" className="op-main">
      {route.page === 'research'
        ? <BacktestArchive key={route.magic ?? 'all'} initialSearch={route.magic === null ? '' : String(route.magic)} />
        : !auth.ready || (auth.user && auth.verifyingRole) ? <LoadingBlock label="正在验证运营者身份…" />
        : operator && auth.userId ? <div className="op-stack"><PortfolioWorkspace key={auth.userId} userId={auth.userId} tradeBook={tradeBook} selected={route.magic}
            choose={magic => navigate('portfolio', magic)} research={s => research(s.magic)} />
            {route.magic === null && <ResearchCompare open={research} />}</div>
        : <div className="op-stack">
            <section className="op-gateway"><div className="op-gateway-copy">
              <h1>自营策略管理台</h1><p className="op-desc">逐户核对净损益、交易成本与持仓，跟踪各策略和组合的收益及回撤。</p>
              <button type="button" onClick={() => navigate('research')} className="op-research-link">浏览历史回测 <ArrowUpRight size={16} /></button>
            </div><div className="op-signin">
              {auth.user && auth.roleUnavailable ? <><h2>权限核对暂不可用</h2><button className="op-link mt-3" onClick={auth.refreshRole}>重新核对</button></>
                : auth.user ? <><h2>当前账号没有运营权限</h2><p className="op-desc">请使用已授权的运营账号。</p><button className="op-link mt-3" onClick={() => void auth.signOut()}>退出当前账号</button></>
                : auth.authConfigured ? <OwnerSignIn /> : <><h2>运营者登录尚未配置</h2><p className="op-desc">历史回测可继续浏览。</p></>}
            </div></section>
            <ResearchCompare open={research} />
          </div>}
    </main>
    <PasswordRecoveryModal />
  </div>;
}

export function App() {
  return <ToastProvider><AuthProvider><OperatorShell /></AuthProvider></ToastProvider>;
}
