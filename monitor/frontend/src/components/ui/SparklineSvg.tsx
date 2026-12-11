import React, { useId } from 'react';

interface SparklineSvgProps {
  data: number[];
  /** true = draw in the gain colour, false = loss colour. Pass the sign of the change the line represents. */
  positive: boolean;
  width?: number;
  height?: number;
}

export const SparklineSvg: React.FC<SparklineSvgProps> = ({ data, positive, width = 112, height = 30 }) => {
  const fillId = useId();
  const clean = Array.isArray(data) ? data.filter((v) => Number.isFinite(v)) : [];

  if (clean.length < 2) {
    return <div className="rounded bg-[#22242A]" style={{ width, height }} aria-hidden="true" />;
  }

  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;
  const pad = 3;

  const points = clean.map((v, i) => {
    const x = pad + (i / (clean.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const stroke = positive ? '#86D99F' : '#F26682';
  const areaPoints = `${pad},${height - pad} ${points.join(' ')} ${width - pad},${height - pad}`;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible" aria-hidden="true">
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <polygon points={areaPoints} fill={`url(#${fillId})`} />
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points.join(' ')}
      />
    </svg>
  );
};
