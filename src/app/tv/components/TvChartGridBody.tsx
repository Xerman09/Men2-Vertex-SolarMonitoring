'use client';

import React from 'react';
import type { AssetHealthStatus } from '@/app/fleet/types';
import { PlantSolarCurve } from '@/app/fleet/components/PlantSolarCurve';
import type { DailyAnalyticsPoint } from '@/lib/analytics-data';
import {
  computeTvWeeklyProfitSummary,
  getTvScopeKey,
  type TvChartGridSlide,
} from '../types';
import { WeeklySolarDemandBars } from './WeeklySolarDemandBars';

interface WeeklyScopeCacheEntry {
  series: DailyAnalyticsPoint[] | null;
  ts: number;
}

interface TvChartGridBodyProps {
  slide: TvChartGridSlide;
  tariffRatePhp: number;
  exportCreditPhp: number;
  weeklySeriesByScope: Record<string, WeeklyScopeCacheEntry>;
  weeklyLoadingKeys: Record<string, boolean>;
  showPrices: boolean;
}

const STATUS_TONES: Record<AssetHealthStatus, string> = {
  ONLINE: 'text-emerald-500',
  STANDBY: 'text-sky-400',
  FAULT: 'text-rose-500',
  OFFLINE: 'text-amber-500',
};

function formatPhp(amount: number): string {
  return `PHP ${Math.round(amount).toLocaleString('en-US')}`;
}

function StatusChip({ status }: { status: AssetHealthStatus }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 font-mono text-[clamp(0.52rem,0.42rem+0.18vw,0.68rem)] font-bold uppercase tracking-[0.08em] ${STATUS_TONES[status]}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {status}
    </span>
  );
}

function ChartTileHeader({ plant }: { plant: TvChartGridSlide['plants'][number] }) {
  return (
    <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border/40 pb-1.5">
      <div className="min-w-0">
        <div className="truncate font-headline text-[clamp(0.82rem,0.55rem+0.55vw,1.15rem)] font-bold leading-tight text-foreground">
          {plant.plant.stationName}
        </div>
        <div className="truncate font-mono text-[clamp(0.55rem,0.42rem+0.22vw,0.72rem)] text-muted-foreground">
          {plant.accountName}
          {plant.capacityKw > 0 ? ` · ${plant.capacityKw.toFixed(0)} kWp` : ''}
        </div>
      </div>
      <StatusChip status={plant.status} />
    </div>
  );
}

function LineChartTile({ plant }: { plant: TvChartGridSlide['plants'][number] }) {
  return (
    <div
      data-tv-chart-tile={plant.plantKey}
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-card/55 p-[clamp(0.6rem,1vw,1.1rem)] shadow-sm"
    >
      <ChartTileHeader plant={plant} />
      <div className="mt-1.5 min-h-0 flex-1">
        <PlantSolarCurve
          capacityKw={plant.capacityKw}
          livePowerKw={plant.livePowerKw}
          dailyYieldKwh={plant.dailyYieldKwh}
          demandKw={plant.demandKw}
          gridPowerKw={plant.gridPowerKw}
          utilizationPct={plant.utilizationPct}
          scope={{
            accountId: plant.accountId,
            stationId: String(plant.plant.stationId),
          }}
          height="100%"
          className="h-full w-full"
          showLabels={true}
          variant="compact"
        />
      </div>
    </div>
  );
}

function BarChartTile({
  plant,
  tariffRatePhp,
  exportCreditPhp,
  weeklySeriesByScope,
  weeklyLoadingKeys,
  showPrices,
}: {
  plant: TvChartGridSlide['plants'][number];
  tariffRatePhp: number;
  exportCreditPhp: number;
  weeklySeriesByScope: Record<string, WeeklyScopeCacheEntry>;
  weeklyLoadingKeys: Record<string, boolean>;
  showPrices: boolean;
}) {
  const scopeKey = getTvScopeKey({
    accountId: plant.accountId,
    stationId: String(plant.plant.stationId),
  });
  const plantDays = (weeklySeriesByScope[scopeKey]?.series ?? []).slice(-7);
  const plantLoading = Boolean(weeklyLoadingKeys[scopeKey]);
  const plantProfit = computeTvWeeklyProfitSummary(plantDays, tariffRatePhp, exportCreditPhp);
  const plantHasDemand = Boolean(plantProfit && plantProfit.weekDemandKwh > 0);

  return (
    <div
      data-tv-chart-tile={plant.plantKey}
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-card/55 p-[clamp(0.6rem,1vw,1.1rem)] shadow-sm"
    >
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border/40 pb-1.5">
        <div className="min-w-0">
          <div className="truncate font-headline text-[clamp(0.82rem,0.55rem+0.55vw,1.15rem)] font-bold leading-tight text-foreground">
            {plant.plant.stationName}
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono text-[clamp(0.55rem,0.42rem+0.22vw,0.72rem)] text-muted-foreground">
              {plant.accountName}
            </span>
            <StatusChip status={plant.status} />
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="font-mono text-[clamp(0.6rem,0.45rem+0.3vw,0.82rem)] font-bold text-emerald-400 tabular-nums">
            {plantProfit
              ? showPrices
                ? formatPhp(plantProfit.realizedProfitPhp)
                : `${plantProfit.weekSolarKwh.toFixed(0)} kWh`
              : '--'}
          </div>
          <div className="font-mono text-[clamp(0.5rem,0.4rem+0.16vw,0.62rem)] text-muted-foreground">
            {plantProfit?.demandOffsetPct !== null && plantProfit?.demandOffsetPct !== undefined
              ? `${plantProfit.demandOffsetPct}% offset`
              : '7D yield'}
          </div>
        </div>
      </div>

      <div className="mt-1 flex min-h-0 flex-1 flex-col">
        {plantLoading && plantDays.length === 0 ? (
          <div className="flex flex-1 items-center justify-center font-mono text-xs text-muted-foreground">
            Loading 7D…
          </div>
        ) : plantDays.length === 0 ? (
          <div className="flex flex-1 items-center justify-center font-mono text-xs text-muted-foreground">
            No 7D telemetry
          </div>
        ) : (
          <WeeklySolarDemandBars
            days={plantDays}
            hasDemand={plantHasDemand}
            tariffRatePhp={tariffRatePhp}
            exportCreditPhp={exportCreditPhp}
            showPrices={showPrices}
            compact
          />
        )}
      </div>
    </div>
  );
}

/**
 * Strict 2x2 chart wall. Always reserves four equal cells, so pages with fewer
 * than four plants keep stable TV geometry.
 */
export function TvChartGridBody({
  slide,
  tariffRatePhp,
  exportCreditPhp,
  weeklySeriesByScope,
  weeklyLoadingKeys,
  showPrices,
}: TvChartGridBodyProps) {
  return (
    <div
      data-tv-chart-grid
      className="grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-[clamp(0.6rem,1vw,1.15rem)]"
    >
      {[0, 1, 2, 3].map((slot) => {
        const plant = slide.plants[slot];
        if (!plant) {
          return (
            <div
              key={`empty-${slot}`}
              data-tv-chart-slot={slot + 1}
              aria-hidden="true"
              className="min-h-0 rounded-2xl border border-dashed border-border/40 bg-card/20"
            />
          );
        }
        return slide.chartType === 'line' ? (
          <LineChartTile key={plant.plantKey} plant={plant} />
        ) : (
          <BarChartTile
            key={plant.plantKey}
            plant={plant}
            tariffRatePhp={tariffRatePhp}
            exportCreditPhp={exportCreditPhp}
            weeklySeriesByScope={weeklySeriesByScope}
            weeklyLoadingKeys={weeklyLoadingKeys}
            showPrices={showPrices}
          />
        );
      })}
    </div>
  );
}
