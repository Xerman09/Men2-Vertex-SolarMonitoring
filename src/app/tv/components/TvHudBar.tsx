'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Maximize2,
  Minimize2,
  EyeOff,
  X,
  AlertTriangle,
  Layers,
  LayoutGrid,
  Banknote,
  Star,
  Radio,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { TvBriefSeverity } from '@/lib/gemini-tv-brief';
import { getPlantGroupSelectionLabel } from '@/lib/plant-groups';
import type { TvSlide } from '../types';

export const TV_INTERVAL_OPTIONS_SEC = [15, 30, 60] as const;
export type TvIntervalSeconds = (typeof TV_INTERVAL_OPTIONS_SEC)[number];
export const DEFAULT_TV_INTERVAL_SEC: TvIntervalSeconds = 15;

export interface TvScopeAccountOption {
  id: string;
  name: string;
}

export interface TvScopeStationOption {
  stationId: string;
  stationName: string;
  accountId: string;
}

export interface TvScopeGroupOption {
  id: string;
  name: string;
}

interface TvHudBarProps {
  slides: TvSlide[];
  activeIndex: number;
  paused: boolean;
  intervalSec: TvIntervalSeconds;
  progressRatio: number;
  hudVisible: boolean;
  isFullscreen: boolean;
  isStale: boolean;
  manilaClock: string;
  headline: string;
  severity: TvBriefSeverity;
  scopeAccountOptions?: TvScopeAccountOption[];
  scopeStationOptions?: TvScopeStationOption[];
  scopeGroupOptions?: TvScopeGroupOption[];
  selectedAccountId?: string;
  selectedStationId?: string;
  selectedGroupIds?: string[];
  defaultGroupIds?: string[];
  savingDefaultGroups?: boolean;
  displayMode?: 'slides' | 'grid';
  showPrices?: boolean;
  onSelectAccount?: (accountId: string) => void;
  onSelectStation?: (stationId: string) => void;
  onToggleGroup?: (groupId: string) => void;
  onClearGroups?: () => void;
  onSetDefaultGroups?: () => void;
  onGroupMenuOpenChange?: (open: boolean) => void;
  onToggleDisplayMode?: () => void;
  onTogglePrices?: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSelectSlide: (idx: number) => void;
  onTogglePause: () => void;
  onChangeInterval: (sec: TvIntervalSeconds) => void;
  onToggleFullscreen: () => void;
  onHideHud?: () => void;
}

function ScrollingTickerText({ text }: { text: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const [overflowPx, setOverflowPx] = useState(0);

  useEffect(() => {
    const measure = () => {
      const container = containerRef.current;
      const el = textRef.current;
      if (!container || !el) return;
      const diff = Math.ceil(el.scrollWidth - container.clientWidth);
      setOverflowPx(diff > 4 ? diff : 0);
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    if (containerRef.current) ro.observe(containerRef.current);
    if (textRef.current) ro.observe(textRef.current);
    return () => ro.disconnect();
  }, [text]);

  const durationSec = Math.max(8, Math.min(26, Math.round(overflowPx / 38) + 6));

  return (
    <div ref={containerRef} className="min-w-0 flex-1 overflow-hidden">
      <p
        ref={textRef}
        key={text}
        className={`inline-block whitespace-nowrap font-mono text-sm sm:text-base font-semibold text-foreground ${
          overflowPx > 0 ? 'tv-ticker-scrolling' : 'tv-kpi-stagger'
        }`}
        style={
          overflowPx > 0
            ? ({
                '--tv-ticker-overflow': `${overflowPx}px`,
                '--tv-ticker-duration': `${durationSec}s`,
              } as React.CSSProperties)
            : undefined
        }
      >
        {text}
      </p>
    </div>
  );
}

export function TvHudBar({
  slides,
  activeIndex,
  paused,
  intervalSec,
  progressRatio,
  hudVisible,
  isFullscreen,
  isStale,
  manilaClock,
  headline,
  severity,
  scopeAccountOptions = [],
  scopeStationOptions = [],
  scopeGroupOptions = [],
  selectedAccountId = 'ALL',
  selectedStationId = 'ALL',
  selectedGroupIds = [],
  defaultGroupIds = [],
  savingDefaultGroups = false,
  displayMode = 'slides',
  showPrices = false,
  onSelectAccount,
  onSelectStation,
  onToggleGroup,
  onClearGroups,
  onSetDefaultGroups,
  onGroupMenuOpenChange,
  onToggleDisplayMode,
  onTogglePrices,
  onPrev,
  onNext,
  onSelectSlide,
  onTogglePause,
  onChangeInterval,
  onToggleFullscreen,
  onHideHud,
}: TvHudBarProps) {
  const [groupMenuOpen, setGroupMenuOpen] = useState<boolean>(false);
  const groupMenuRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);

  const showOverlay = hudVisible || groupMenuOpen;
  const showAccountFilter = scopeAccountOptions.length > 1 && Boolean(onSelectAccount);
  const showStationFilter = scopeStationOptions.length > 1 && Boolean(onSelectStation);
  const showGroupFilter = scopeGroupOptions.length > 0 && Boolean(onToggleGroup);
  const showDisplayModeToggle = Boolean(onToggleDisplayMode);

  const groupLabel =
    displayMode === 'grid' && selectedGroupIds.length === 0
      ? 'All Groups'
      : getPlantGroupSelectionLabel(scopeGroupOptions, selectedGroupIds);
  const defaultGroupSet = new Set(defaultGroupIds);
  const isCurrentDefault =
    selectedGroupIds.length === defaultGroupIds.length &&
    selectedGroupIds.every((id) => defaultGroupSet.has(id));

  const closeGroupMenu = () => {
    setGroupMenuOpen(false);
    onGroupMenuOpenChange?.(false);
  };

  // Share the dock's measured width so slide headers can keep their titles
  // clear of the floating control stack at any TV resolution.
  useEffect(() => {
    const dock = dockRef.current;
    if (!dock || typeof ResizeObserver === 'undefined') return;

    const applyWidth = () => {
      const width = Math.ceil(dock.getBoundingClientRect().width);
      if (width > 0) {
        document.documentElement.style.setProperty('--tv-hud-dock-width', `${width}px`);
      }
    };

    applyWidth();
    const observer = new ResizeObserver(applyWidth);
    observer.observe(dock);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--tv-hud-dock-width');
    };
  }, []);

  useEffect(() => {
    if (!groupMenuOpen) return;

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const root = groupMenuRef.current;
      if (!root) return;
      const target = event.target;
      if (target instanceof Node && !root.contains(target)) {
        setGroupMenuOpen(false);
        onGroupMenuOpenChange?.(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setGroupMenuOpen(false);
        onGroupMenuOpenChange?.(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [groupMenuOpen, onGroupMenuOpenChange]);

  // If the available groups disappear while the picker is open (e.g. they were
  // deleted elsewhere), release the HUD hold and collapse the menu.
  useEffect(() => {
    if (showGroupFilter || !groupMenuOpen) return;
    setGroupMenuOpen(false);
    onGroupMenuOpenChange?.(false);
  }, [showGroupFilter, groupMenuOpen, onGroupMenuOpenChange]);

  const tickerAccent =
    severity === 'critical'
      ? 'text-rose-400'
      : severity === 'warning'
        ? 'text-amber-400'
        : 'text-emerald-400';

  return (
    <>
      {/* Auto-hiding top-right TV control dock (always keyboard-reachable via focus-within) */}
      <div
        ref={dockRef}
        data-tv-hud-dock
        className={`tv-hud-fade fixed top-4 right-4 z-40 flex flex-wrap items-center justify-end gap-1.5 rounded-2xl border border-border/80 bg-card/90 px-2.5 py-1.5 shadow-xl backdrop-blur-md focus-within:opacity-100 focus-within:translate-y-0 max-w-[calc(100vw-2rem)] ${
          showOverlay
            ? 'opacity-100 translate-y-0'
            : 'opacity-0 -translate-y-1.5 pointer-events-none focus-within:pointer-events-auto'
        }`}
      >
        {showGroupFilter && (
          <>
            <div ref={groupMenuRef} className="relative flex items-center">
              <button
                type="button"
                onClick={() => {
                  if (groupMenuOpen) {
                    closeGroupMenu();
                  } else {
                    setGroupMenuOpen(true);
                    onGroupMenuOpenChange?.(true);
                  }
                }}
                aria-haspopup="menu"
                aria-expanded={groupMenuOpen}
                aria-label="Filter TV by plant group"
                className="inline-flex min-h-[30px] max-w-[180px] items-center gap-1.5 rounded-lg border border-border/70 bg-background/80 px-2 text-[11px] font-mono font-semibold text-foreground transition-colors hover:bg-muted cursor-pointer focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Layers size={12} className="shrink-0 text-primary" aria-hidden="true" />
                <span className="truncate">{groupLabel}</span>
              </button>

              {groupMenuOpen && (
                <div
                  role="menu"
                  aria-label="Plant group scope"
                  className="absolute right-0 top-full z-50 mt-2 max-h-[60vh] w-60 overflow-y-auto rounded-xl border border-border/80 bg-popover/95 p-1.5 shadow-2xl backdrop-blur-md animate-in fade-in-80"
                >
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={selectedGroupIds.length === 0}
                    onClick={() => onClearGroups?.()}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted cursor-pointer"
                  >
                    <span
                      aria-hidden="true"
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        selectedGroupIds.length === 0
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border/70 bg-background'
                      }`}
                    >
                      {selectedGroupIds.length === 0 && <Check size={11} />}
                    </span>
                    <span className="flex-1 font-semibold">All Plants</span>
                  </button>

                  <div className="my-1 border-t border-border/60" aria-hidden="true" />

                  {scopeGroupOptions.map((group) => {
                    const checked = selectedGroupIds.includes(group.id);
                    return (
                      <button
                        key={group.id}
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={checked}
                        onClick={() => onToggleGroup?.(group.id)}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted cursor-pointer"
                      >
                        <span
                          aria-hidden="true"
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                            checked
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border/70 bg-background'
                          }`}
                        >
                          {checked && <Check size={11} />}
                        </span>
                        <span className="min-w-0 flex-1 truncate">{group.name}</span>
                      </button>
                    );
                  })}

                  {onSetDefaultGroups && (
                    <>
                      <div className="my-1 border-t border-border/60" aria-hidden="true" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={onSetDefaultGroups}
                        disabled={savingDefaultGroups || isCurrentDefault}
                        title="New TV sessions open with this group selection"
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted cursor-pointer disabled:cursor-default disabled:opacity-70"
                      >
                        <Star
                          size={12}
                          className={
                            isCurrentDefault
                              ? 'shrink-0 fill-amber-400 text-amber-400'
                              : 'shrink-0 text-muted-foreground'
                          }
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {savingDefaultGroups
                            ? 'Saving…'
                            : isCurrentDefault
                              ? 'TV default'
                              : 'Set as TV default'}
                        </span>
                        {isCurrentDefault && (
                          <Check size={11} className="shrink-0 text-emerald-500" aria-hidden="true" />
                        )}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="h-5 w-px bg-border/70 mx-0.5" aria-hidden="true" />
          </>
        )}

        {showDisplayModeToggle && (
          <>
            <button
              type="button"
              onClick={onToggleDisplayMode}
              aria-pressed={displayMode === 'grid'}
              aria-label="Show only account chart grids"
              title="Show only account chart grids (hide individual plant slides)"
              className={`inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border px-2 text-[11px] font-mono font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation ${
                displayMode === 'grid'
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border/70 bg-background/80 text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <LayoutGrid size={13} aria-hidden="true" />
              <span>Grids</span>
            </button>
            <div className="h-5 w-px bg-border/70 mx-0.5" aria-hidden="true" />
          </>
        )}

        {onTogglePrices && (
          <>
            <button
              type="button"
              onClick={onTogglePrices}
              aria-pressed={showPrices}
              aria-label="Show prices in TV slides"
              title={
                showPrices
                  ? 'Hide prices (PHP); show energy harvest only'
                  : 'Show prices (PHP) in the TV slides'
              }
              className={`inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border px-2 text-[11px] font-mono font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation ${
                showPrices
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border/70 bg-background/80 text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Banknote size={13} aria-hidden="true" />
              <span>Prices</span>
            </button>
            <div className="h-5 w-px bg-border/70 mx-0.5" aria-hidden="true" />
          </>
        )}

        {(showAccountFilter || showStationFilter) && (
          <>
            <div className="flex items-center gap-1.5" role="group" aria-label="Scope filter">
              {showAccountFilter && (
                <select
                  aria-label="Filter TV by account"
                  value={selectedAccountId}
                  onChange={(e) => onSelectAccount?.(e.target.value)}
                  className="min-h-[30px] max-w-[160px] rounded-lg border border-border/70 bg-background/80 px-2 text-[11px] font-mono font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring cursor-pointer"
                >
                  <option value="ALL">All Accounts</option>
                  {scopeAccountOptions.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                    </option>
                  ))}
                </select>
              )}
              {showStationFilter && (
                <select
                  aria-label="Filter TV by station"
                  value={selectedStationId}
                  onChange={(e) => onSelectStation?.(e.target.value)}
                  className="min-h-[30px] max-w-[170px] rounded-lg border border-border/70 bg-background/80 px-2 text-[11px] font-mono font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring cursor-pointer"
                >
                  <option value="ALL">All Stations</option>
                  {scopeStationOptions.map((st) => (
                    <option key={`${st.accountId}:${st.stationId}`} value={st.stationId}>
                      {st.stationName}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="h-5 w-px bg-border/70 mx-0.5" aria-hidden="true" />
          </>
        )}

        <button
          type="button"
          onClick={onPrev}
          aria-label="Previous slide"
          className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-xl text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation"
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onTogglePause}
          aria-label={paused ? 'Play slideshow' : 'Pause slideshow'}
          className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center gap-1 rounded-xl px-2.5 text-xs font-mono font-semibold text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation"
        >
          {paused ? (
            <>
              <Play size={14} aria-hidden="true" />
              <span>Play</span>
            </>
          ) : (
            <>
              <Pause size={14} aria-hidden="true" />
              <span>Pause</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onNext}
          aria-label="Next slide"
          className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-xl text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation"
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>

        <div className="h-5 w-px bg-border/70 mx-0.5" aria-hidden="true" />

        <div className="flex items-center gap-1" role="group" aria-label="Slide duration">
          {TV_INTERVAL_OPTIONS_SEC.map((sec) => {
            const active = intervalSec === sec;
            return (
              <button
                key={sec}
                type="button"
                onClick={() => onChangeInterval(sec)}
                aria-current={active ? 'true' : undefined}
                className={`min-h-[30px] min-w-[34px] px-2 rounded-lg text-[11px] font-mono font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation ${
                  active
                    ? 'bg-primary text-primary-foreground border border-primary'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted border border-transparent'
                }`}
              >
                {sec}s
              </button>
            );
          })}
        </div>

        <div className="h-5 w-px bg-border/70 mx-0.5" aria-hidden="true" />

        <button
          type="button"
          onClick={onToggleFullscreen}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-xl text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation"
        >
          {isFullscreen ? (
            <Minimize2 size={16} aria-hidden="true" />
          ) : (
            <Maximize2 size={16} aria-hidden="true" />
          )}
        </button>

        {onHideHud && (
          <button
            type="button"
            onClick={onHideHud}
            title="Hide top bar (H) — move pointer to show"
            aria-label="Hide top control bar (move pointer to show again)"
            className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation"
          >
            <EyeOff size={15} aria-hidden="true" />
          </button>
        )}

        <Link
          href="/fleet"
          aria-label="Exit TV Slideshow"
          className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center gap-1 rounded-xl px-2.5 text-xs font-mono font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors focus-visible:outline-2 focus-visible:outline-ring touch-manipulation"
        >
          <X size={15} aria-hidden="true" />
          <span>Exit</span>
        </Link>
      </div>

      {/* Persistent bottom presentation ribbon (docked below slide stage, never overlapping slides) */}
      <footer className="shrink-0 z-30 border-t border-border/50 bg-card/85 backdrop-blur-md">
        <div className="h-[2px] w-full bg-muted/40 overflow-hidden" aria-hidden="true">
          <div
            className="tv-progress-fill h-full w-full origin-left bg-primary"
            style={{
              transform: `scaleX(${Math.max(0, Math.min(1, progressRatio))})`,
            }}
          />
        </div>

        <div className="flex w-full items-center justify-between gap-4 px-[clamp(1.5rem,3.5vw,3.5rem)] py-2">
          {/* Dynamic Slide Commentary Ticker */}
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {severity === 'critical' ? (
              <AlertTriangle size={16} className="text-rose-400 shrink-0" aria-hidden="true" />
            ) : (
              <Radio size={15} className={`${tickerAccent} shrink-0`} aria-hidden="true" />
            )}
            <ScrollingTickerText text={headline} />
            {isStale && (
              <Badge variant="warning" className="font-mono text-[10px] shrink-0">
                Stale
              </Badge>
            )}
          </div>

          {/* Slide Navigation Markers (non-color active distinction via shape + border, adaptive for dynamic decks) */}
          {slides.length > 1 && slides.length <= 12 && (
            <nav aria-label="Choose a slide" className="hidden md:flex items-center gap-1 shrink-0">
              {slides.map((s, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onSelectSlide(idx)}
                    aria-label={`Go to slide ${idx + 1}: ${s.title}`}
                    aria-current={isActive ? 'true' : undefined}
                    className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-ring touch-manipulation"
                  >
                    <span
                      aria-hidden="true"
                      className={`block rounded-full transition-all ${
                        isActive
                          ? 'h-2.5 w-7 bg-primary border border-primary-foreground/50'
                          : 'h-2 w-2 bg-muted-foreground/45 hover:bg-muted-foreground/80 border border-transparent'
                      }`}
                    />
                  </button>
                );
              })}
            </nav>
          )}

          {slides.length > 12 && (
            <div className="hidden md:flex items-center shrink-0">
              <select
                aria-label="Choose a slide"
                value={activeIndex}
                onChange={(e) => onSelectSlide(Number(e.target.value))}
                className="min-h-[28px] max-w-[240px] rounded-lg border border-border/70 bg-background/80 px-2 text-xs font-mono font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring cursor-pointer"
              >
                {slides.map((s, idx) => (
                  <option key={s.id} value={idx}>
                    {idx + 1}. {s.title}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Slide Counter & Manila Clock */}
          <div className="flex items-center gap-3 font-mono text-sm sm:text-base tabular-nums shrink-0 text-muted-foreground">
            <span>
              <strong className="text-foreground">{activeIndex + 1}</strong> / {slides.length}
            </span>
            <span className="h-3.5 w-px bg-border/60" aria-hidden="true" />
            <time className="font-semibold text-foreground">{manilaClock}</time>
          </div>
        </div>
      </footer>
    </>
  );
}
