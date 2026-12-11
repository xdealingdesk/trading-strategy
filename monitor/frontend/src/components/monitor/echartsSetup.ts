import { useEffect, useRef, type RefObject } from 'react';
import * as echarts from 'echarts/core';
import { HeatmapChart, LineChart } from 'echarts/charts';
import type { HeatmapSeriesOption, LineSeriesOption } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import type {
  DataZoomComponentOption,
  GridComponentOption,
  LegendComponentOption,
  TooltipComponentOption,
  VisualMapComponentOption,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { escapeHtml, fmtUtcTimestamp } from '../../lib/format';

// Only the pieces the monitor draws: keeps the lazily loaded monitor chunk small.
echarts.use([
  LineChart,
  HeatmapChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  VisualMapComponent,
  CanvasRenderer,
]);

export type MonitorChartOption = echarts.ComposeOption<
  | LineSeriesOption
  | HeatmapSeriesOption
  | GridComponentOption
  | TooltipComponentOption
  | LegendComponentOption
  | DataZoomComponentOption
  | VisualMapComponentOption
>;

export { echarts };

/**
 * One ECharts instance per mount of the returned container: created on mount, disposed on unmount, resized
 * with the container. `baseOption` is applied once at creation (axes, styles, zoom); `update` is merged on
 * every change, so the user's zoom window and legend selection survive data refreshes. Components listed
 * in `replaceMerge` are replaced as a whole (e.g. 'series' when the set of compared strategies changes).
 * The container element must be rendered unconditionally.
 */
export function useEChart(
  baseOption: MonitorChartOption,
  update: MonitorChartOption | null,
  replaceMerge?: readonly string[],
): RefObject<HTMLDivElement | null> {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.EChartsType | null>(null);
  const baseRef = useRef(baseOption);
  const replaceKey = replaceMerge?.join(',') ?? '';

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chart.setOption(baseRef.current);
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(el);
    return () => {
      observer.disconnect();
      chartRef.current = null;
      chart.dispose();
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !update) return;
    if (replaceKey) chart.setOption(update, { replaceMerge: replaceKey.split(',') });
    else chart.setOption(update);
  }, [update, replaceKey]);

  return containerRef;
}

// ---- tooltips --------------------------------------------------------------------------------------
// ECharts renders tooltip formatter output as HTML. Every string that reaches it (strategy names come from
// users / the MT5 account pool) goes through escapeHtml.

export const TOOLTIP_STYLE = {
  backgroundColor: '#1A1B1F',
  borderColor: '#2E323C',
  borderWidth: 1,
  padding: [6, 9],
  confine: true,
  textStyle: { color: '#F0F5F5', fontSize: 11 },
} satisfies TooltipComponentOption;

export const AXIS_LINE = { lineStyle: { color: '#262932' } };
export const AXIS_LABEL = { color: '#757E80', fontSize: 10 };
export const SPLIT_LINE = { lineStyle: { color: '#1E2027' } };

export function tooltipHeader(text: string): string {
  return `<div style="margin-bottom:3px;color:#757E80;font-size:10.5px">${escapeHtml(text)}</div>`;
}

export function tooltipRow(color: string, label: string, value: string, valueColor = '#F0F5F5'): string {
  return (
    '<div style="display:flex;align-items:center;gap:6px;line-height:17px">' +
    `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${escapeHtml(color)}"></span>` +
    `<span style="flex:1;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#C4CCCC">${escapeHtml(label)}</span>` +
    `<span style="margin-left:10px;font-weight:700;color:${escapeHtml(valueColor)}">${escapeHtml(value)}</span>` +
    '</div>'
  );
}

export interface TooltipItem {
  seriesId: string;
  seriesName: string;
  color: string;
  /** y value of a [time, value] point, or the raw value. */
  value: unknown;
  /** Raw data item. */
  data: unknown;
  axisValue: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Normalises the formatter params of ECharts (one item or a list) without trusting their shape. */
export function tooltipItems(raw: unknown): TooltipItem[] {
  const list: unknown[] = Array.isArray(raw) ? raw : [raw];
  return list.filter(isRecord).map((p) => {
    const value = p.value;
    return {
      seriesId: typeof p.seriesId === 'string' ? p.seriesId : '',
      seriesName: typeof p.seriesName === 'string' ? p.seriesName : '',
      color: typeof p.color === 'string' ? p.color : '#C4CCCC',
      value: Array.isArray(value) ? value[1] : value,
      data: p.data,
      axisValue: p.axisValue,
    };
  });
}

/** Header of an axis tooltip on a time axis (milliseconds), in UTC like every table of the monitor. */
export function timeAxisHeader(items: TooltipItem[]): string {
  const ms = Number(items[0]?.axisValue);
  return Number.isFinite(ms) ? tooltipHeader(`${fmtUtcTimestamp(ms / 1000)} UTC`) : '';
}
