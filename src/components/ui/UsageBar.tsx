import React from 'react';
import { STAGE_THRESHOLDS } from '../../utils/patternStage';

/** 活用度進度條（0～100；10 可用、40 熟練、100 精通；語言模型改版 ④） */
export function UsageBar({ usage }: { usage: number }) {
  return (
    <div aria-hidden="true" className="relative h-1 rounded-full bg-line">
      <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${Math.min(100, Math.max(0, usage))}%` }} />
      {[STAGE_THRESHOLDS.usable, STAGE_THRESHOLDS.proficient].map(at => (
        <span key={at} className={`absolute -top-[3px] h-2.5 w-0.5 ${usage >= at ? 'bg-ink' : 'bg-muted/60'}`} style={{ left: `${at}%` }} />
      ))}
    </div>
  );
}
