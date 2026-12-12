import { useEffect, useMemo, useState } from 'react';
import { nextOccurrenceUtcMs, parseLocalTime, ROLLOVER_LOCAL_TIME, timeZoneLabel } from '../lib/zonedTime';
import { useArenaConfig } from './useArenaData';

export interface ZeroOvernightInfo {
  /** false while /api/arena/config is not loaded: show no times then. */
  known: boolean;
  timeZone: string;
  /** e.g. "纽约时间 16:55" */
  cutoffLabel: string;
  /** e.g. "纽约时间 17:00" */
  rolloverLabel: string;
  /** One sentence for tooltips / hints next to the zero-overnight switch. The single wording used everywhere. */
  explain: string;
}

/**
 * Wording of the zero-overnight rule, built from the server configuration:
 * positions flagged zero-overnight are closed automatically at the cutoff (New York 16:55);
 * positions that are not flagged pay / receive overnight swap at the rollover (New York 17:00).
 */
export function useZeroOvernight(): ZeroOvernightInfo {
  const { data: config } = useArenaConfig();
  const cutoff = config?.zeroOvernightCutoff;
  return useMemo(() => {
    if (!cutoff || !cutoff.timeZone || !parseLocalTime(cutoff.localTime ?? '')) {
      return {
        known: false,
        timeZone: '',
        cutoffLabel: '',
        rolloverLabel: '',
        explain: '零过夜：开启后持仓会在每日收盘结算前由服务端自动平仓，不计隔夜利息；具体时间以平台配置为准。',
      };
    }
    const zone = timeZoneLabel(cutoff.timeZone);
    const cutoffLabel = `${zone} ${cutoff.localTime}`;
    const rolloverLabel = `${zone} ${ROLLOVER_LOCAL_TIME}`;
    return {
      known: true,
      timeZone: cutoff.timeZone,
      cutoffLabel,
      rolloverLabel,
      explain: `零过夜：开启后，该持仓会在${cutoffLabel}由服务端自动平仓；未开启的持仓在${rolloverLabel}计收隔夜利息。`,
    };
  }, [cutoff]);
}

/**
 * Seconds until the next zero-overnight cutoff (DST aware), ticking every second.
 * null while the configuration is not loaded or the time zone is unknown to the browser.
 */
export function useCutoffCountdown(): { secondsLeft: number | null; cutoffUtcMs: number | null } {
  const { data: config } = useArenaConfig();
  const timeZone = config?.zeroOvernightCutoff?.timeZone ?? '';
  const localTime = config?.zeroOvernightCutoff?.localTime ?? '';
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!timeZone || !localTime) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [timeZone, localTime]);

  const skipWeekends = (config?.environment ?? 'LIVE').toUpperCase() !== 'DEMO';
  return useMemo(() => {
    if (!timeZone || !localTime) return { secondsLeft: null, cutoffUtcMs: null };
    const cutoffUtcMs = nextOccurrenceUtcMs(timeZone, localTime, nowMs, skipWeekends);
    return {
      cutoffUtcMs,
      secondsLeft: cutoffUtcMs === null ? null : Math.max(0, Math.round((cutoffUtcMs - nowMs) / 1000)),
    };
  }, [timeZone, localTime, nowMs, skipWeekends]);
}
