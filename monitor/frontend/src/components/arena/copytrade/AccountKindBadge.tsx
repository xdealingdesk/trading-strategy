import React from 'react';
import { accountKindMeta, TONE_PILL } from '../../../lib/marketMeta';

/**
 * LIVE_STRATEGY / SHADOW_STRATEGY / PAPER_USER from the server. Shadow strategies are simulated and are never
 * labelled as live; the tooltip carries the full description.
 */
export const AccountKindBadge: React.FC<{ kind: string | null | undefined; className?: string }> = ({
  kind,
  className = '',
}) => {
  const meta = accountKindMeta(kind);
  return (
    <span
      title={meta.description}
      className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap ${TONE_PILL[meta.tone]} ${className}`}
    >
      {meta.label}
    </span>
  );
};
