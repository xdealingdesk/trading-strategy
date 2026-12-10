import React from 'react';

interface SparklineSvgProps {
  data: number[];
  positive: boolean;
  width?: number;
  height?: number;
}

export const SparklineSvg: React.FC<SparklineSvgProps> = ({
  data,
  positive,
  width = 112,
  height = 30,
}) => {
  if (!data || data.length < 2) {
    return <div className="h-[30px] w-[112px] rounded bg-slate-800/40" />;
  }

  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pad = 3;

  const points = data.map((v, i) => {
    const x = pad + (i / (data.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const stroke = positive ? '#10b981' : '#f43f5e';
  const fillId = `spark-${positive ? 'up' : 'dn'}-${data.length}-${Math.round(min * 10)}`;
  const areaPoints = `${pad},${height - pad} ${points.join(' ')} ${width - pad},${height - pad}`;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible">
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
