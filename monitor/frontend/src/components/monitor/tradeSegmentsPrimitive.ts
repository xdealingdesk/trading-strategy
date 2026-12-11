import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';

/** Straight line from a trade's entry (time, price) to its exit. Times must be bar times of the chart. */
export interface TradeSegment {
  fromTime: UTCTimestamp;
  fromPrice: number;
  toTime: UTCTimestamp;
  toPrice: number;
  color: string;
  width: number;
  dashed: boolean;
}

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

/**
 * Draws entry -> exit lines of closed trades on the candlestick pane. Attached once per chart; the segments
 * are replaced with setSegments() on every data refresh. Unlike one line series per trade, it adds no points
 * to the time scale, does not take part in autoscaling and handles overlapping trades.
 */
export class TradeSegmentsPrimitive implements ISeriesPrimitive<Time> {
  private segments: readonly TradeSegment[] = [];
  private attachedTo: SeriesAttachedParameter<Time> | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    this.views = [{ renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.attachedTo = param;
  }

  detached(): void {
    this.attachedTo = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  setSegments(segments: readonly TradeSegment[]): void {
    this.segments = segments;
    this.attachedTo?.requestUpdate();
  }

  private draw(target: DrawTarget): void {
    const param = this.attachedTo;
    if (!param || this.segments.length === 0) return;
    const timeScale = param.chart.timeScale();
    const series = param.series;
    target.useMediaCoordinateSpace(({ context }) => {
      context.save();
      context.lineCap = 'round';
      for (const s of this.segments) {
        const x1 = timeScale.timeToCoordinate(s.fromTime);
        const x2 = timeScale.timeToCoordinate(s.toTime);
        const y1 = series.priceToCoordinate(s.fromPrice);
        const y2 = series.priceToCoordinate(s.toPrice);
        if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
        context.beginPath();
        context.strokeStyle = s.color;
        context.lineWidth = s.width;
        context.setLineDash(s.dashed ? [4, 3] : []);
        context.moveTo(x1, y1);
        context.lineTo(x2, y2);
        context.stroke();
      }
      context.restore();
    });
  }
}
