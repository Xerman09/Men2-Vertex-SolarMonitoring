'use client';

import React from 'react';
import type { AssetHealthStatus } from '@/app/fleet/types';
import type { FleetPlantNode } from '@/app/fleet/types';
import type { TvGridSlide } from '../types';

interface TvGridSlideBodyProps {
  slide: TvGridSlide;
  tariffRatePhp: number;
}

const STATUS_TONES: Record<AssetHealthStatus, string> = {
  ONLINE: 'text-emerald-500',
  STANDBY: 'text-sky-400',
  FAULT: 'text-rose-500',
  OFFLINE: 'text-amber-500',
};

function formatSignedKw(value: number): string {
  if (!Number.isFinite(value)) return '0.0';
  return value > 0 ? `+${value.toFixed(1)}` : value.toFixed(1);
}

function PlantStatus({ status }: { status: AssetHealthStatus }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 font-mono text-[clamp(0.52rem,0.42rem+0.2vw,0.68rem)] font-bold uppercase tracking-[0.1em] ${STATUS_TONES[status]}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {status}
    </span>
  );
}

function GridMetric({
  label,
  value,
  unit,
  valueClass = 'text-foreground',
}: {
  label: string;
  value: string;
  unit?: string;
  valueClass?: string;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-col justify-center rounded-xl border border-border/30 bg-background/25 px-[clamp(0.45rem,0.8vw,0.85rem)] py-[clamp(0.2rem,0.45vh,0.4rem)]">
      <span className="truncate font-mono text-[clamp(0.52rem,0.42rem+0.18vw,0.68rem)] uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </span>
      <span
        className={`whitespace-nowrap font-mono text-[clamp(0.9rem,0.6rem+0.65vw,1.45rem)] font-bold leading-tight tabular-nums ${valueClass}`}
      >
        {value}
        {unit && (
          <span className="ml-1 text-[clamp(0.55rem,0.42rem+0.22vw,0.78rem)] font-semibold text-muted-foreground">
            {unit}
          </span>
        )}
      </span>
    </div>
  );
}

function GridPlantTile({ plant, tariffRatePhp }: { plant: FleetPlantNode; tariffRatePhp: number }) {
  const demandKw = typeof plant.demandKw === 'number' ? plant.demandKw : null;
  const gridKw = typeof plant.gridPowerKw === 'number' ? plant.gridPowerKw : null;
  const batterySoc =
    typeof plant.batterySoc === 'number' && plant.batterySoc > 0 ? plant.batterySoc : null;
  const utilizationPct = Math.min(100, Math.max(0, plant.utilizationPct));
  const savingsPhp = Math.round(plant.dailyYieldKwh * tariffRatePhp);

  return (
    <div
      data-tv-grid-tile={plant.plantKey}
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-card/55 p-[clamp(0.7rem,1.15vw,1.25rem)] shadow-sm"
    >
      <div className="flex min-w-0 shrink-0 items-start justify-between gap-[clamp(0.4rem,1vw,1rem)]">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="min-w-0 truncate font-headline text-[clamp(0.95rem,0.62rem+0.7vw,1.4rem)] font-bold leading-tight text-foreground">
              {plant.plant.stationName}
            </h2>
            <PlantStatus status={plant.status} />
          </div>
          <div className="mt-0.5 truncate font-mono text-[clamp(0.6rem,0.45rem+0.28vw,0.78rem)] text-muted-foreground">
            {plant.accountName}
            {plant.capacityKw > 0 ? ` · ${plant.capacityKw.toFixed(0)} kWp` : ''}
          </div>
        </div>

        <div className="shrink-0 text-right">
          <div className="font-mono text-[clamp(0.52rem,0.42rem+0.2vw,0.68rem)] uppercase tracking-[0.14em] text-muted-foreground">
            Live Solar
          </div>
          <div className="font-mono text-[clamp(1.45rem,0.8rem+1.9vw,2.7rem)] font-bold leading-none tabular-nums text-amber-500">
            {plant.livePowerKw.toFixed(1)}
            <span className="ml-1 text-[clamp(0.6rem,0.45rem+0.3vw,0.85rem)] font-semibold text-muted-foreground">
              kW
            </span>
          </div>
        </div>
      </div>

      <div className="mt-[clamp(0.4rem,0.85vh,0.7rem)] flex shrink-0 items-center gap-2">
        <span className="font-mono text-[clamp(0.52rem,0.42rem+0.18vw,0.68rem)] uppercase tracking-[0.12em] text-muted-foreground">
          Utilization
        </span>
        <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted/60">
          <div
            className="h-full rounded-full bg-gradient-to-r from-amber-500 to-amber-300"
            style={{ width: `${utilizationPct > 0 ? Math.max(2, utilizationPct) : 0}%` }}
          />
        </div>
        <span className="w-10 shrink-0 text-right font-mono text-[clamp(0.65rem,0.5rem+0.3vw,0.85rem)] font-bold tabular-nums text-foreground">
          {Math.round(utilizationPct)}%
        </span>
      </div>

      <div className="mt-[clamp(0.4rem,0.9vh,0.8rem)] grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-[clamp(0.3rem,0.55vw,0.6rem)] border-t border-border/40 pt-[clamp(0.35rem,0.8vh,0.7rem)]">
        <GridMetric
          label="Today Yield"
          value={plant.dailyYieldKwh.toFixed(1)}
          unit="kWh"
          valueClass="text-amber-400"
        />
        <GridMetric
          label="Today Savings"
          value={`PHP ${savingsPhp.toLocaleString('en-US')}`}
          valueClass="text-emerald-400"
        />
        <GridMetric
          label="Demand"
          value={demandKw !== null ? demandKw.toFixed(1) : '--'}
          unit={demandKw !== null ? 'kW' : undefined}
          valueClass="text-indigo-400"
        />
        <GridMetric
          label="Grid Net"
          value={gridKw !== null ? formatSignedKw(gridKw) : '--'}
          unit={gridKw !== null ? 'kW' : undefined}
          valueClass={gridKw !== null && gridKw < 0 ? 'text-rose-400' : 'text-emerald-500'}
        />
      </div>

      <div className="mt-[clamp(0.3rem,0.6vh,0.5rem)] flex shrink-0 items-center justify-between gap-3 border-t border-border/30 pt-[clamp(0.3rem,0.55vh,0.5rem)] font-mono tabular-nums">
        <span className="text-[clamp(0.52rem,0.42rem+0.18vw,0.68rem)] uppercase tracking-[0.12em] text-muted-foreground">
          BESS SoC
        </span>
        <span className="text-[clamp(0.72rem,0.55rem+0.35vw,0.95rem)] font-bold text-cyan-400">
          {batterySoc !== null ? `${Math.round(batterySoc)}%` : '--'}
        </span>
      </div>
    </div>
  );
}

/**
 * 2x2 grouped-plant wall. Always reserves four equal cells so the layout keeps
 * stable TV geometry while a page has fewer than four plants.
 */
export function TvGridSlideBody({ slide, tariffRatePhp }: TvGridSlideBodyProps) {
  return (
    <div
      data-tv-grid
      className="grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-[clamp(0.65rem,1.1vw,1.25rem)]"
    >
      {[0, 1, 2, 3].map((slot) => {
        const plant = slide.plants[slot];
        if (!plant) {
          return (
            <div
              key={`empty-${slot}`}
              data-tv-grid-slot={slot + 1}
              aria-hidden="true"
              className="min-h-0 rounded-2xl border border-dashed border-border/40 bg-card/20"
            />
          );
        }
        return <GridPlantTile key={plant.plantKey} plant={plant} tariffRatePhp={tariffRatePhp} />;
      })}
    </div>
  );
}
