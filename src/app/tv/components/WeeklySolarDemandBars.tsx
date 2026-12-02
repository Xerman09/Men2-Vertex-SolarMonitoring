'use client';

import React from 'react';
import type { DailyAnalyticsPoint } from '@/lib/analytics-data';

function formatPhp(amount: number): string {
  return `PHP ${Math.round(amount).toLocaleString('en-US')}`;
}

export function WeeklySolarDemandBars({
  days,
  hasDemand,
  tariffRatePhp,
  exportCreditPhp,
  showPrices = true,
  compact = false,
}: {
  days: DailyAnalyticsPoint[];
  hasDemand: boolean;
  tariffRatePhp: number;
  exportCreditPhp: number;
  showPrices?: boolean;
  compact?: boolean;
}) {
  const maxScaleKwh = Math.max(
    1,
    ...days.map((d) => Math.max(d.solarYieldKwh || 0, d.loadDemandKwh || 0))
  );

  return (
    <div className={`relative flex-1 flex flex-col justify-end ${compact ? 'pt-2' : 'pt-6'}`}>
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 flex flex-col justify-between ${
          compact ? 'top-6 bottom-7' : 'top-12 bottom-10'
        }`}
      >
        <div className="border-t border-dashed border-border/35" />
        <div className="border-t border-dashed border-border/35" />
        <div className="border-t border-border/50" />
      </div>

      <div
        className={`relative z-10 grid grid-cols-7 items-end h-full ${
          compact ? 'gap-1.5' : 'gap-2.5 sm:gap-4'
        }`}
      >
        {days.map((day, idx) => {
          const solarKwh = Math.max(0, day.solarYieldKwh || 0);
          const demandKwh = Math.max(0, day.loadDemandKwh || 0);
          const expKwh = Math.max(0, day.gridExportKwh || 0);
          const selfKwh =
            day.selfConsumptionKwh > 0
              ? Math.min(solarKwh, day.selfConsumptionKwh)
              : Math.max(0, solarKwh - expKwh);
          const daySavedPhp = hasDemand
            ? selfKwh * tariffRatePhp + expKwh * exportCreditPhp
            : solarKwh * tariffRatePhp;
          const dayOffsetPct =
            demandKwh > 0 ? Math.min(100, Math.round((selfKwh / demandKwh) * 100)) : null;
          const solarPct = Math.max(4, Math.min(100, (solarKwh / maxScaleKwh) * 100));
          const demandPct =
            demandKwh > 0 ? Math.max(4, Math.min(100, (demandKwh / maxScaleKwh) * 100)) : 2;

          return (
            <div
              key={day.date}
              style={{ '--tv-stagger': idx } as React.CSSProperties}
              className="tv-kpi-stagger h-full flex flex-col items-center justify-end gap-0.5 font-mono tabular-nums"
            >
              {!compact && showPrices && (
                <div className="text-sm sm:text-base font-bold text-emerald-400">
                  {formatPhp(daySavedPhp)}
                </div>
              )}
              <div
                className={
                  compact
                    ? 'text-[10px] font-semibold text-muted-foreground'
                    : 'text-xs sm:text-sm font-semibold text-muted-foreground'
                }
              >
                {dayOffsetPct !== null
                  ? `${dayOffsetPct}%`
                  : `${solarKwh.toFixed(0)}`}
                {!compact && dayOffsetPct !== null ? ' offset' : !compact ? ' kWh' : ''}
              </div>
              <div
                className={`w-full flex-1 flex items-end justify-center ${
                  compact
                    ? 'max-w-[36px] min-h-[54px] gap-0.5'
                    : 'max-w-[78px] min-h-[100px] gap-1.5'
                }`}
              >
                <div
                  className="w-1/2 rounded-t-md bg-gradient-to-t from-amber-600 via-amber-500 to-amber-300 shadow-[0_0_20px_-6px_rgba(245,158,11,0.45)]"
                  style={{ height: `${solarPct}%` }}
                />
                <div
                  className={`w-1/2 rounded-t-md ${
                    demandKwh > 0
                      ? 'bg-gradient-to-t from-indigo-700/80 via-indigo-500/80 to-indigo-400/85'
                      : 'bg-indigo-500/25'
                  }`}
                  style={{ height: `${demandPct}%` }}
                />
              </div>
              <div
                className={
                  compact
                    ? 'text-[10px] text-foreground font-semibold pt-0.5'
                    : 'text-xs sm:text-sm text-foreground font-semibold pt-1'
                }
              >
                {day.date.slice(5)}
              </div>
              <div className={compact ? 'text-[10px] leading-none' : 'text-xs sm:text-sm leading-none'}>
                <span className="text-amber-400">{solarKwh.toFixed(0)}</span>
                <span className="text-muted-foreground">/</span>
                <span className="text-indigo-400">{demandKwh.toFixed(0)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
