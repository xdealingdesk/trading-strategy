import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { useConfirm } from '../components/ui/ConfirmProvider';
import { useToast } from '../components/ui/ToastProvider';
import { quantApi } from '../lib/api';
import { errorMessage } from '../lib/http';
import { qk } from '../lib/queryKeys';
import type { AddMt5PoolAccountRequest } from '../types/quant';

/**
 * Data hooks of the strategy monitor (sign-in required). Same rules as useArenaData.ts.
 * Portfolio overview and strategy list are additionally pushed over SignalR ("PortfolioSnapshot").
 */

export function useMonitorHealth(enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.health(userId),
    queryFn: ({ signal }) => quantApi.getHealth(signal),
    enabled: isAuthenticated && enabled,
    refetchInterval: 20_000,
  });
}

export function usePortfolioOverview(enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.overview(userId),
    queryFn: ({ signal }) => quantApi.getOverview(signal),
    enabled: isAuthenticated && enabled,
    refetchInterval: 15_000,
  });
}

export function useStrategies(enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.strategies(userId),
    queryFn: ({ signal }) => quantApi.getStrategies(signal),
    enabled: isAuthenticated && enabled,
    refetchInterval: 5_000,
  });
}

/** Strategy detail refreshes on its own while it is on screen (it used to be fetched once and go stale). */
export function useStrategyDetail(strategyId: string, enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.strategyDetail(userId, strategyId),
    queryFn: ({ signal }) => quantApi.getStrategyDetail(strategyId, signal),
    enabled: isAuthenticated && enabled && Boolean(strategyId),
    refetchInterval: 10_000,
  });
}

export function useStrategyDeals(strategyId: string, enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.strategyDeals(userId, strategyId),
    queryFn: ({ signal }) => quantApi.getStrategyDeals(strategyId, 500, signal),
    enabled: isAuthenticated && enabled && Boolean(strategyId),
    refetchInterval: 15_000,
  });
}

export function useStrategyCandles(strategyId: string, timeframe: string, enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.strategyCandles(userId, strategyId, timeframe),
    queryFn: ({ signal }) => quantApi.getStrategyCandles(strategyId, timeframe, 320, undefined, signal),
    enabled: isAuthenticated && enabled && Boolean(strategyId),
    refetchInterval: 15_000,
  });
}

export function useStrategyComparison(ids: string[], enabled = true) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: qk.compare(userId, ids),
    queryFn: ({ signal }) => quantApi.compareStrategies(ids, signal),
    enabled: isAuthenticated && enabled && ids.length > 0,
    refetchInterval: 30_000,
  });
}

/** MT5 account pool. Admin-only on the server; never requested for other users. */
export function useMt5Pool(enabled = true, fast = false) {
  const { userId, isAdmin } = useAuth();
  return useQuery({
    queryKey: qk.mt5Pool(userId),
    queryFn: ({ signal }) => quantApi.getMt5Pool(signal),
    enabled: isAdmin && enabled,
    refetchInterval: fast ? 4_000 : 15_000,
  });
}

/** Admin actions on the MT5 account pool. Removal asks for confirmation. Resolve to true/false, never throw. */
export function usePoolActions() {
  const { userId, isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();

  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.mt5Pool(userId) }),
      queryClient.invalidateQueries({ queryKey: qk.strategies(userId) }),
      queryClient.invalidateQueries({ queryKey: qk.overview(userId) }),
    ]);
  }, [queryClient, userId]);

  const addAccount = useCallback(
    async (request: AddMt5PoolAccountRequest): Promise<boolean> => {
      if (!isAdmin) {
        toast.error('仅管理员可以管理账户池');
        return false;
      }
      try {
        await quantApi.addMt5PoolAccount(request);
        toast.success(`已添加账号 ${request.login}，等待服务端同步数据`);
        await refresh();
        return true;
      } catch (err) {
        toast.error(`添加账号失败：${errorMessage(err)}`);
        return false;
      }
    },
    [isAdmin, refresh, toast],
  );

  const removeAccount = useCallback(
    async (login: number, name?: string): Promise<boolean> => {
      if (!isAdmin) {
        toast.error('仅管理员可以管理账户池');
        return false;
      }
      const ok = await confirm({
        title: '确认移除账户',
        body: `将从账户池移除 MT5 账号 ${login}${name ? `（${name}）` : ''}。该账号将停止同步，并从策略监控与榜单中消失；移除后需重新输入凭据才能再次添加。`,
        confirmLabel: '移除账户',
        danger: true,
      });
      if (!ok) return false;
      try {
        await quantApi.removeMt5PoolAccount(login);
        toast.info(`已移除账号 ${login}`);
        await refresh();
        return true;
      } catch (err) {
        toast.error(`移除账号失败：${errorMessage(err)}`);
        return false;
      }
    },
    [confirm, isAdmin, refresh, toast],
  );

  return useMemo(() => ({ addAccount, removeAccount, refresh }), [addAccount, removeAccount, refresh]);
}
