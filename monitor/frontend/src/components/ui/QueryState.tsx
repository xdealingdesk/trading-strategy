import React from 'react';
import { AlertTriangle, Inbox, Loader2, RefreshCw } from 'lucide-react';
import { ApiError, errorMessage } from '../../lib/http';

/**
 * The three non-happy states every data view must render:
 *   loading  -> <LoadingBlock />
 *   error    -> <ErrorNotice error={query.error} onRetry={() => void query.refetch()} />
 *   empty    -> <EmptyState title=... />
 * A view must never show an endless spinner or a blank panel when a request failed.
 */

interface LoadingBlockProps {
  label?: string;
  className?: string;
}

export const LoadingBlock: React.FC<LoadingBlockProps> = ({ label = '加载中…', className = '' }) => (
  <div
    role="status"
    className={`flex items-center justify-center gap-2 py-10 text-xs font-semibold text-[#757E80] ${className}`}
  >
    <Loader2 className="h-4 w-4 animate-spin" />
    <span>{label}</span>
  </div>
);

interface ErrorNoticeProps {
  error: unknown;
  onRetry?: () => void;
  /** What failed, e.g. "行情加载失败". */
  title?: string;
  /** Single-line variant for tight places (table headers, cards). */
  compact?: boolean;
  /** Shown for 401 errors, e.g. a button that opens the sign-in dialog. */
  onSignIn?: () => void;
  className?: string;
}

export const ErrorNotice: React.FC<ErrorNoticeProps> = ({
  error,
  onRetry,
  title = '数据加载失败',
  compact = false,
  onSignIn,
  className = '',
}) => {
  const message = errorMessage(error);
  const unauthorized = error instanceof ApiError && error.isUnauthorized;

  const actions = (
    <>
      {unauthorized && onSignIn && (
        <button
          type="button"
          onClick={onSignIn}
          className="rounded-md bg-[#F0F5F5] px-2.5 py-1 text-[11px] font-bold text-[#0C0C0F] transition hover:bg-white"
        >
          重新登录
        </button>
      )}
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1 rounded-md border border-[#F26682]/40 px-2.5 py-1 text-[11px] font-bold text-[#F26682] transition hover:bg-[#F26682]/10"
        >
          <RefreshCw className="h-3 w-3" /> 重试
        </button>
      )}
    </>
  );

  if (compact) {
    return (
      <div
        role="alert"
        className={`flex flex-wrap items-center gap-2 rounded-lg border border-[#F26682]/30 bg-[#231418] px-2.5 py-1.5 text-[11px] text-[#F26682] ${className}`}
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 break-words">
          {title}：{message}
        </span>
        {actions}
      </div>
    );
  }

  return (
    <div
      role="alert"
      className={`flex flex-col items-center gap-2 rounded-xl border border-[#F26682]/30 bg-[#1B1316] px-4 py-8 text-center ${className}`}
    >
      <AlertTriangle className="h-6 w-6 text-[#F26682]" />
      <div className="text-sm font-extrabold text-[#F0F5F5]">{title}</div>
      <div className="max-w-md text-xs leading-relaxed break-words text-[#C4CCCC]">{message}</div>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{actions}</div>
    </div>
  );
};

interface EmptyStateProps {
  title: string;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ title, description, icon, action, className = '' }) => (
  <div className={`flex flex-col items-center gap-1.5 px-4 py-10 text-center ${className}`}>
    <div className="text-[#4B5157]">{icon ?? <Inbox className="h-7 w-7" />}</div>
    <div className="text-xs font-bold text-[#C4CCCC]">{title}</div>
    {description && <div className="max-w-sm text-[11px] leading-relaxed text-[#757E80]">{description}</div>}
    {action && <div className="mt-2">{action}</div>}
  </div>
);
