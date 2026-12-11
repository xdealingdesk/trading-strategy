import React from 'react';
import { AlertTriangle } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Name of the area for the message, e.g. "交易终端". */
  area?: string;
  /** When any of these values change, the boundary resets (e.g. the active tab). */
  resetKeys?: readonly unknown[];
  /** Full-screen variant for the application root. */
  fullScreen?: boolean;
}

interface ErrorBoundaryState {
  error: Error | null;
}

function sameKeys(a: readonly unknown[] = [], b: readonly unknown[] = []): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

/**
 * Catches render errors so that one broken view cannot blank the whole application. It never claims that
 * an order was or was not executed: after a crash the user is told to verify positions after reloading.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    // No remote error reporting is configured; keep the details available in the console.
    console.error('[Trading X] render error', error, info.componentStack);
  }

  componentDidUpdate(prev: ErrorBoundaryProps): void {
    if (this.state.error && !sameKeys(prev.resetKeys, this.props.resetKeys)) {
      this.setState({ error: null });
    }
  }

  private readonly retry = (): void => {
    this.setState({ error: null });
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    const { area, fullScreen } = this.props;
    return (
      <div
        role="alert"
        className={`flex flex-col items-center justify-center gap-3 px-4 text-center ${
          fullScreen ? 'min-h-screen bg-[#111214]' : 'rounded-xl border border-[#F26682]/30 bg-[#1B1316] py-12'
        }`}
      >
        <AlertTriangle className="h-7 w-7 text-[#F26682]" />
        <div className="text-sm font-extrabold text-[#F0F5F5]">{area ? `${area}出现错误` : '页面出现错误'}</div>
        <p className="max-w-md text-xs leading-relaxed text-[#C4CCCC]">
          界面渲染失败，已停止显示该区域以避免展示错误数据。若您刚刚提交过订单或平仓操作，请在恢复后到「模拟资产」核对持仓与成交记录。
        </p>
        <p className="max-w-md font-mono-num text-[10.5px] break-words text-[#757E80]">{error.message}</p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={this.retry}
            className="rounded-lg border border-[#2B2D36] bg-[#18191E] px-3.5 py-1.5 text-xs font-bold text-[#C4CCCC] transition hover:text-white"
          >
            重试
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-[#86D99F] px-3.5 py-1.5 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE3B1]"
          >
            刷新页面
          </button>
        </div>
      </div>
    );
  }
}
