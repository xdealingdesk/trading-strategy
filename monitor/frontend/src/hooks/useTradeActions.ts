import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { useConfirm } from '../components/ui/ConfirmProvider';
import { useToast } from '../components/ui/ToastProvider';
import { arenaApi } from '../lib/arenaApi';
import { estimateMarginUsd } from '../lib/contract';
import { feedStore } from '../lib/feedStore';
import { fmtLots, fmtPrice, fmtUsd } from '../lib/format';
import { errorMessage } from '../lib/http';
import { lotSpecOf, validateLots } from '../lib/lots';
import { accountModeName, tradeBlockReason } from '../lib/marketMeta';
import { sideLabel, validateStops, type OrderSide } from '../lib/orderRules';
import { qk } from '../lib/queryKeys';
import type {
  ArenaAccountModeDto,
  CfdMarketTickerDto,
  CreateCopyTaskRequest,
  FlashArenaStateDto,
  ModifyPositionRequest,
  PaperAccountDto,
  PaperCopyTaskDto,
  PaperPositionDto,
  PlaceOrderRequest,
  UpdateArenaProfileRequest,
} from '../types/arena';

type PositionRef = Pick<PaperPositionDto, 'positionId' | 'symbol' | 'side' | 'lots' | 'floatingPnl'>;

export interface PlaceOrderOptions {
  /**
   * Ask before sending. Use for one-click entry points (cards, lists, dock) where the user did not fill
   * a ticket. The dialog offers "本次会话内不再提示".
   */
  confirm?: boolean;
}

/**
 * Every state-changing action of the paper account. Each action
 *  - requires sign-in (opens the dialog otherwise),
 *  - asks for confirmation when it is destructive or irreversible,
 *  - shows the server's own `{ error }` text when the request is rejected,
 *  - refreshes the affected caches,
 *  - resolves to true/false (or the created object) and never throws.
 */
export function useTradeActions() {
  const { requireAuth, userId } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();

  const findMarket = useCallback(
    (symbol: string): CfdMarketTickerDto | undefined =>
      queryClient.getQueryData<CfdMarketTickerDto[]>(qk.markets())?.find((m) => m.symbol === symbol),
    [queryClient],
  );

  const refreshPaper = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.paperAccount(userId) }),
      queryClient.invalidateQueries({ queryKey: qk.paperPositions(userId) }),
      queryClient.invalidateQueries({ queryKey: qk.paperTrades(userId) }),
      queryClient.invalidateQueries({ queryKey: qk.terminalRoot(userId) }),
    ]);
  }, [queryClient, userId]);

  const placeOrder = useCallback(
    async (request: PlaceOrderRequest, options: PlaceOrderOptions = {}): Promise<boolean> => {
      if (!requireAuth()) return false;

      const market = findMarket(request.symbol);
      const blocked = tradeBlockReason(market, feedStore.getHealth().feedDown);
      if (blocked) {
        toast.error(`无法下单：${blocked}`);
        return false;
      }
      const lotCheck = validateLots(request.lots, lotSpecOf(market));
      if (!lotCheck.ok) {
        toast.error(`无法下单：${lotCheck.error}`);
        return false;
      }
      const stops = validateStops(request.side as OrderSide, market, request.stopLoss ?? null, request.takeProfit ?? null);
      const stopsError = stops.stopLossError ?? stops.takeProfitError;
      if (stopsError) {
        toast.error(`无法下单：${stopsError}`);
        return false;
      }

      if (options.confirm) {
        const account = queryClient.getQueryData<PaperAccountDto>(qk.paperAccount(userId));
        const margin = account ? estimateMarginUsd(market, lotCheck.lots, account.leverage) : null;
        const ok = await confirm({
          title: '确认模拟盘下单',
          body: [
            `${request.symbol} ${sideLabel(request.side)} ${fmtLots(lotCheck.lots)} 手，市价成交。`,
            margin !== null ? `预估占用保证金 ${fmtUsd(margin)}。` : '',
            request.stopLoss || request.takeProfit ? '' : '未设置止损 / 止盈，可在持仓中补充。',
            request.zeroOvernight ? '已开启零过夜。' : '',
            '模拟盘使用虚拟资金。',
          ]
            .filter(Boolean)
            .join(' '),
          confirmLabel: '确认下单',
          rememberKey: 'quick-order',
        });
        if (!ok) return false;
      }

      try {
        const res = await arenaApi.placeOrder({ ...request, lots: lotCheck.lots });
        const p = res.position;
        toast.success(
          `模拟盘成交：${p.symbol} ${sideLabel(p.side)} ${fmtLots(p.lots)} 手 @ ${fmtPrice(p.entryPrice, market?.digits)}${
            p.zeroOvernight ? ' · 零过夜' : ''
          }`,
        );
        if (res.account) queryClient.setQueryData(qk.paperAccount(userId), res.account);
        await refreshPaper();
        return true;
      } catch (err) {
        toast.error(`下单被拒绝：${errorMessage(err, '下单失败')}`);
        return false;
      }
    },
    [confirm, findMarket, queryClient, refreshPaper, requireAuth, toast, userId],
  );

  const closePosition = useCallback(
    async (position: PositionRef, closePercent = 100): Promise<boolean> => {
      if (!requireAuth()) return false;
      const full = closePercent >= 100;
      const ok = await confirm({
        title: full ? '确认全部平仓' : `确认平仓 ${closePercent}%`,
        body: `${position.symbol} ${sideLabel(position.side)} ${fmtLots(position.lots)} 手，当前浮动盈亏 ${fmtUsd(
          position.floatingPnl,
          true,
        )}。将按当前市价平掉${full ? '全部' : ` ${closePercent}% `}仓位，成交后无法撤销。`,
        confirmLabel: '确认平仓',
        danger: true,
      });
      if (!ok) return false;
      try {
        const res = await arenaApi.closePosition(position.positionId, closePercent);
        const t = res.closedTrade;
        const text = `已平仓${full ? '' : ` ${closePercent}%`}：${t.symbol} 净盈亏 ${fmtUsd(t.netPnl, true)}（手续费 ${fmtUsd(
          t.commission,
        )}，隔夜利息 ${fmtUsd(t.swap)}）`;
        if (t.netPnl >= 0) toast.success(text);
        else toast.info(text);
        if (res.account) queryClient.setQueryData(qk.paperAccount(userId), res.account);
        await refreshPaper();
        return true;
      } catch (err) {
        toast.error(`平仓失败：${errorMessage(err)}`);
        await refreshPaper();
        return false;
      }
    },
    [confirm, queryClient, refreshPaper, requireAuth, toast, userId],
  );

  const closeAllPositions = useCallback(
    async (positions: PositionRef[]): Promise<boolean> => {
      if (!requireAuth() || positions.length === 0) return false;
      const floating = positions.reduce((sum, p) => sum + (Number.isFinite(p.floatingPnl) ? p.floatingPnl : 0), 0);
      const ok = await confirm({
        title: `确认全部平仓（${positions.length} 笔）`,
        body: `将按当前市价依次平掉全部 ${positions.length} 笔持仓，合计浮动盈亏 ${fmtUsd(floating, true)}。成交后无法撤销。`,
        confirmLabel: '全部平仓',
        danger: true,
      });
      if (!ok) return false;
      let closed = 0;
      let netPnl = 0;
      const failures: string[] = [];
      for (const p of positions) {
        try {
          const res = await arenaApi.closePosition(p.positionId, 100);
          closed += 1;
          netPnl += res.closedTrade.netPnl;
        } catch (err) {
          failures.push(`${p.symbol}：${errorMessage(err)}`);
        }
      }
      await refreshPaper();
      if (closed > 0) toast.info(`已平仓 ${closed} 笔，合计净盈亏 ${fmtUsd(netPnl, true)}`);
      if (failures.length > 0) toast.error(`${failures.length} 笔平仓失败：${failures.slice(0, 3).join('；')}`);
      return failures.length === 0;
    },
    [confirm, refreshPaper, requireAuth, toast],
  );

  const modifyPosition = useCallback(
    async (position: Pick<PaperPositionDto, 'positionId' | 'symbol' | 'side'>, patch: ModifyPositionRequest): Promise<boolean> => {
      if (!requireAuth()) return false;
      const market = findMarket(position.symbol);
      const side: OrderSide = position.side === 'SHORT' ? 'SHORT' : 'LONG';
      // 0 removes a level (server semantics), so only positive prices are side-checked.
      const level = (v: number | null | undefined) => (typeof v === 'number' && v > 0 ? v : null);
      const stops = validateStops(side, market, level(patch.stopLoss), level(patch.takeProfit));
      const stopsError = stops.stopLossError ?? stops.takeProfitError;
      if (stopsError) {
        toast.error(`无法修改：${stopsError}`);
        return false;
      }
      try {
        await arenaApi.modifyPosition(position.positionId, patch);
        toast.success(`${position.symbol} 持仓已更新`);
        await refreshPaper();
        return true;
      } catch (err) {
        toast.error(`修改被拒绝：${errorMessage(err)}`);
        return false;
      }
    },
    [findMarket, refreshPaper, requireAuth, toast],
  );

  const switchAccountMode = useCallback(
    async (mode: ArenaAccountModeDto, resetBalance: boolean): Promise<boolean> => {
      if (!requireAuth()) return false;
      const name = accountModeName(mode.mode);
      const capital = fmtUsd(mode.initialCapital);
      const ok = await confirm(
        resetBalance
          ? {
              title: `确认重置${name}`,
              body: `账户资金将恢复为初始资金 ${capital}，该账户当前的持仓与交易记录会被清除，且无法恢复。`,
              confirmLabel: '确认重置',
              danger: true,
            }
          : {
              title: `切换到${name}`,
              body: `杠杆 ${mode.leverage}x，初始资金 ${capital}，${mode.ranked ? '成绩计入排行榜' : '成绩不计入排行榜'}。`,
              confirmLabel: '确认切换',
            },
      );
      if (!ok) return false;
      try {
        const account = await arenaApi.switchAccountMode(mode.mode, resetBalance);
        if (account) queryClient.setQueryData(qk.paperAccount(userId), account);
        toast.success(resetBalance ? `${name}已重置为 ${capital}` : `已切换到${name}`);
        await refreshPaper();
        return true;
      } catch (err) {
        toast.error(`${resetBalance ? '重置' : '切换'}失败：${errorMessage(err)}`);
        return false;
      }
    },
    [confirm, queryClient, refreshPaper, requireAuth, toast, userId],
  );

  const createCopyTask = useCallback(
    async (request: CreateCopyTaskRequest): Promise<PaperCopyTaskDto | null> => {
      if (!requireAuth()) return null;
      try {
        const task = await arenaApi.createCopyTask(request);
        toast.success(`已创建模拟跟单：${task.targetHandle}`);
        await queryClient.invalidateQueries({ queryKey: qk.copyTasks(userId) });
        return task;
      } catch (err) {
        toast.error(`创建跟单失败：${errorMessage(err)}`);
        return null;
      }
    },
    [queryClient, requireAuth, toast, userId],
  );

  const toggleCopyTask = useCallback(
    async (taskId: string, active: boolean): Promise<boolean> => {
      if (!requireAuth()) return false;
      try {
        await arenaApi.toggleCopyTask(taskId, active);
        toast.info(active ? '跟单已恢复' : '跟单已暂停');
        await queryClient.invalidateQueries({ queryKey: qk.copyTasks(userId) });
        return true;
      } catch (err) {
        toast.error(`操作失败：${errorMessage(err)}`);
        return false;
      }
    },
    [queryClient, requireAuth, toast, userId],
  );

  const deleteCopyTask = useCallback(
    async (task: Pick<PaperCopyTaskDto, 'taskId' | 'targetHandle'>): Promise<boolean> => {
      if (!requireAuth()) return false;
      const ok = await confirm({
        title: '确认删除跟单任务',
        body: `将停止跟随 ${task.targetHandle} 并删除该任务，无法恢复。已由该任务开出的持仓不会自动平仓。`,
        confirmLabel: '删除任务',
        danger: true,
      });
      if (!ok) return false;
      try {
        await arenaApi.deleteCopyTask(task.taskId);
        toast.info('跟单任务已删除');
        await queryClient.invalidateQueries({ queryKey: qk.copyTasks(userId) });
        return true;
      } catch (err) {
        toast.error(`删除失败：${errorMessage(err)}`);
        return false;
      }
    },
    [confirm, queryClient, requireAuth, toast, userId],
  );

  const createCallout = useCallback(
    async (payload: { symbol: string; side: string; content: string; positionId?: string }): Promise<boolean> => {
      if (!requireAuth()) return false;
      try {
        await arenaApi.createCallout(payload);
        toast.success(`观点已发布：${payload.symbol} ${sideLabel(payload.side)}`);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: qk.calloutsRoot() }),
          queryClient.invalidateQueries({ queryKey: qk.terminalRoot(userId) }),
        ]);
        return true;
      } catch (err) {
        toast.error(`发布失败：${errorMessage(err)}`);
        return false;
      }
    },
    [queryClient, requireAuth, toast, userId],
  );

  const toggleCalloutLike = useCallback(
    async (calloutId: string): Promise<{ liked: boolean; likes: number } | null> => {
      if (!requireAuth()) return null;
      try {
        const res = await arenaApi.toggleCalloutLike(calloutId);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: qk.calloutsRoot() }),
          queryClient.invalidateQueries({ queryKey: qk.terminalRoot(userId) }),
        ]);
        return { liked: res.liked, likes: res.likes };
      } catch (err) {
        toast.error(`点赞失败：${errorMessage(err)}`);
        return null;
      }
    },
    [queryClient, requireAuth, toast, userId],
  );

  const deleteCallout = useCallback(
    async (calloutId: string): Promise<boolean> => {
      if (!requireAuth()) return false;
      const ok = await confirm({
        title: '确认删除观点',
        body: '删除后该观点将从观点广场与终端列表中移除，且无法恢复。',
        confirmLabel: '确认删除',
        danger: true,
      });
      if (!ok) return false;
      try {
        await arenaApi.deleteCallout(calloutId);
        toast.info('观点已删除');
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: qk.calloutsRoot() }),
          queryClient.invalidateQueries({ queryKey: qk.terminalRoot(userId) }),
        ]);
        return true;
      } catch (err) {
        toast.error(`删除失败：${errorMessage(err)}`);
        return false;
      }
    },
    [confirm, queryClient, requireAuth, toast, userId],
  );

  const updateProfile = useCallback(
    async (payload: UpdateArenaProfileRequest): Promise<boolean> => {
      if (!requireAuth()) return false;
      try {
        const updated = await arenaApi.updateProfile(payload);
        queryClient.setQueryData(qk.profile(userId), updated);
        toast.success('个人资料设置已保存');
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: qk.paperAccount(userId) }),
          queryClient.invalidateQueries({ queryKey: qk.traders() }),
          queryClient.invalidateQueries({ queryKey: qk.calloutsRoot() }),
        ]);
        return true;
      } catch (err) {
        toast.error(`保存失败：${errorMessage(err)}`);
        return false;
      }
    },
    [queryClient, requireAuth, toast, userId],
  );

  const placeFlashBet = useCallback(
    async (symbol: string, direction: 'UP' | 'DOWN', stakePts: number): Promise<boolean> => {
      if (!requireAuth()) return false;
      try {
        const res = await arenaApi.placeFlashBet({ symbol, direction, stakePts });
        toast.success(
          // The server's own figures: it may adjust the stake, and it locks the multiplier at fill time.
          `已提交预测：${symbol} ${direction === 'UP' ? '看涨' : '看跌'} · ${res.bet.stakePts} 积分 · 锁定赔率 ${res.bet.lockedMultiplier.toFixed(2)}x`,
        );
        if (res.state) queryClient.setQueryData<FlashArenaStateDto>(qk.flash(userId, symbol), res.state);
        await queryClient.invalidateQueries({ queryKey: qk.paperAccount(userId) });
        return true;
      } catch (err) {
        toast.error(`提交失败：${errorMessage(err)}`);
        return false;
      }
    },
    [queryClient, requireAuth, toast, userId],
  );

  return useMemo(
    () => ({
      placeOrder,
      closePosition,
      closeAllPositions,
      modifyPosition,
      switchAccountMode,
      createCopyTask,
      toggleCopyTask,
      deleteCopyTask,
      createCallout,
      toggleCalloutLike,
      deleteCallout,
      updateProfile,
      placeFlashBet,
    }),
    [
      placeOrder,
      closePosition,
      closeAllPositions,
      modifyPosition,
      switchAccountMode,
      createCopyTask,
      toggleCopyTask,
      deleteCopyTask,
      createCallout,
      toggleCalloutLike,
      deleteCallout,
      updateProfile,
      placeFlashBet,
    ],
  );
}
