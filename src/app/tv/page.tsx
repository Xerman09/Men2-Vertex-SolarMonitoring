'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tv, AlertTriangle } from 'lucide-react';
import { useAccount } from '@/lib/account-context';
import { useRole } from '@/lib/role-context';
import { useTariff } from '@/lib/tariff-context';
import { getManilaNowParts, getManilaToday } from '@/lib/manila-time';
import { loadScopedHistory, type HistoryScope } from '@/app/fleet/components/useScopedHistory';
import { usePolling } from '@/lib/usePolling';
import { createLogger } from '@/lib/logger';
import type { DailyAnalyticsPoint } from '@/lib/analytics-data';
import type { TvBriefResult } from '@/lib/gemini-tv-brief';
import type { AggregatedFleetSummary } from '@/lib/types';
import {
  filterAccountsByPlantGroupKeys,
  filterPlantGroupsForAccounts,
  getPlantGroupSelectionLabel,
  parsePlantGroupIdsParam,
  prunePlantGroupSelection,
  resolveSelectedPlantGroupKeys,
  serializePlantGroupIdsParam,
  type PlantGroup,
} from '@/lib/plant-groups';
import {
  DEFAULT_TV_INTERVAL_SEC,
  TvHudBar,
  type TvIntervalSeconds,
  type TvScopeAccountOption,
  type TvScopeGroupOption,
  type TvScopeStationOption,
} from './components/TvHudBar';
import { TvSlideDeck } from './components/TvSlideDeck';
import {
  buildTvSlides,
  filterTvAuthorizedAccounts,
  getSlideTickerCommentary,
  getTvScopeKey,
  isTvAccountChartSlide,
  mergeTvDailySeries,
  paginateAccountChartSlides,
  type TvSlide,
} from './types';

const AGGREGATE_POLL_MS = 30_000;
const BRIEF_POLL_MS = 5 * 60_000;
const GROUPS_POLL_MS = 60_000;
const WEEKLY_SERIES_TTL_MS = 5 * 60_000;
const HUD_IDLE_HIDE_MS = 3_000;
const PIXEL_SHIFT_INTERVAL_MS = 10 * 60_000;
const TV_GROUPS_STORAGE_KEY = 'dsm_tv_group_ids';
const TV_VIEW_STORAGE_KEY = 'dsm_tv_view_mode_v2';
const TV_PRICES_STORAGE_KEY = 'dsm_tv_show_prices';

const log = createLogger('TvSlideshow');

type TvDisplayMode = 'slides' | 'grid';

const SHIFT_OFFSETS: ReadonlyArray<{ x: number; y: number }> = [
  { x: 0, y: 0 },
  { x: 2, y: 1 },
  { x: 1, y: -2 },
  { x: -2, y: -1 },
  { x: -1, y: 2 },
];

interface WeeklyCacheEntry {
  series: DailyAnalyticsPoint[] | null;
  ts: number;
}

export default function TvSlideshowPage() {
  const { accounts: contextAccounts } = useAccount();
  const { isAdmin, isConsumer, user, isInitialized } = useRole();
  const { activeTariff } = useTariff();

  const [aggregate, setAggregate] = useState<AggregatedFleetSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isStale, setIsStale] = useState<boolean>(false);
  const [brief, setBrief] = useState<TvBriefResult | null>(null);

  const [filterAccountId, setFilterAccountId] = useState<string>('ALL');
  const [filterStationId, setFilterStationId] = useState<string>('ALL');
  const [scopeHydrated, setScopeHydrated] = useState<boolean>(false);

  const [plantGroups, setPlantGroups] = useState<PlantGroup[]>([]);
  const [groupsInitialized, setGroupsInitialized] = useState<boolean>(false);
  const [groupsSynced, setGroupsSynced] = useState<boolean>(false);
  const [defaultGroupIds, setDefaultGroupIds] = useState<string[]>([]);
  const [savingDefaultGroups, setSavingDefaultGroups] = useState<boolean>(false);
  const groupSelectionExplicitRef = useRef<boolean>(false);
  const defaultAppliedRef = useRef<boolean>(false);
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  // Grids is the default TV view; an explicit ?view=slides or a saved Slides
  // choice opts out.
  const [displayMode, setDisplayMode] = useState<TvDisplayMode>('grid');
  // Energy-first by default: prices are an explicit opt-in.
  const [showPrices, setShowPrices] = useState<boolean>(false);
  const hudHoldRef = useRef<boolean>(false);
  const hudSuppressUntilRef = useRef<number>(0);

  const [weeklyByScope, setWeeklyByScope] = useState<Record<string, WeeklyCacheEntry>>({});
  const [weeklyLoadingKeys, setWeeklyLoadingKeys] = useState<Record<string, boolean>>({});
  const weeklyCacheRef = useRef<Record<string, WeeklyCacheEntry>>({});
  const weeklyInFlightRef = useRef<Map<string, Promise<void>>>(new Map());

  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [slideDirection, setSlideDirection] = useState<'forward' | 'backward'>('forward');
  const [paused, setPaused] = useState<boolean>(false);
  const [intervalSec, setIntervalSec] = useState<TvIntervalSeconds>(DEFAULT_TV_INTERVAL_SEC);
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  const [hudVisible, setHudVisible] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [shiftIndex, setShiftIndex] = useState<number>(0);
  const [manilaClock, setManilaClock] = useState<string>(() => {
    const p = getManilaNowParts();
    return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} PHT`;
  });

  const [announcement, setAnnouncement] = useState<string>('');
  const didMountSlideRef = useRef(false);
  const consecutiveFailuresRef = useRef(0);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tariffRatePhp = activeTariff?.peakRate ?? 13.9;
  const exportCreditPhp = activeTariff?.exportCredit ?? 0;
  const tariffLabel = activeTariff?.schedule?.shortName || 'Standard PHP';

  // Read optional initial URL scope (?groups=...&accountId=...&stationId=...) safely client-side.
  // The group selection falls back to the kiosk's last stored selection when the
  // URL carries no explicit groups parameter.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const accParam = params.get('accountId')?.trim();
    const staParam = params.get('stationId')?.trim();
    if (accParam && accParam !== 'ALL') setFilterAccountId(accParam);
    if (staParam && staParam !== 'ALL') setFilterStationId(staParam);

    const groupParam = params.get('groups');
    if (params.has('groups')) {
      // An explicit ?groups= param (including empty = all groups) always wins
      // over the admin-managed TV default.
      groupSelectionExplicitRef.current = true;
      const parsedGroups = parsePlantGroupIdsParam(groupParam);
      setSelectedGroupIds(parsedGroups);
      try {
        if (parsedGroups.length > 0) {
          localStorage.setItem(TV_GROUPS_STORAGE_KEY, JSON.stringify(parsedGroups));
        } else {
          localStorage.removeItem(TV_GROUPS_STORAGE_KEY);
        }
      } catch {
        // Storage access unavailable
      }
    } else {
      try {
        const storedGroups = parsePlantGroupIdsParam(
          localStorage.getItem(TV_GROUPS_STORAGE_KEY)
        );
        groupSelectionExplicitRef.current = storedGroups.length > 0;
        setSelectedGroupIds(storedGroups);
      } catch {
        // Storage access unavailable
      }
    }

    const viewParam = params.get('view');
    if (viewParam === 'grid' || viewParam === 'slides') {
      setDisplayMode(viewParam);
      try {
        localStorage.setItem(TV_VIEW_STORAGE_KEY, viewParam);
      } catch {
        // Storage access unavailable
      }
    } else {
      try {
        const storedView = localStorage.getItem(TV_VIEW_STORAGE_KEY);
        if (storedView === 'grid' || storedView === 'slides') {
          setDisplayMode(storedView);
        }
      } catch {
        // Storage access unavailable
      }
    }

    const pricesParam = params.get('prices');
    if (pricesParam === '1' || pricesParam === 'true') {
      setShowPrices(true);
      try {
        localStorage.setItem(TV_PRICES_STORAGE_KEY, '1');
      } catch {
        // Storage access unavailable
      }
    } else if (pricesParam === '0' || pricesParam === 'false') {
      setShowPrices(false);
      try {
        localStorage.removeItem(TV_PRICES_STORAGE_KEY);
      } catch {
        // Storage access unavailable
      }
    } else {
      try {
        if (localStorage.getItem(TV_PRICES_STORAGE_KEY) === '1') {
          setShowPrices(true);
        }
      } catch {
        // Storage access unavailable
      }
    }

    setScopeHydrated(true);
  }, []);

  // Fetch fleet aggregate every 30s, retaining last verified telemetry on transient errors
  const fetchAggregate = useCallback(async () => {
    try {
      const res = await fetch('/api/deye/aggregate');
      if (!res.ok) throw new Error(`aggregate ${res.status}`);
      const json = (await res.json()) as AggregatedFleetSummary;
      setAggregate(json);
      consecutiveFailuresRef.current = 0;
      setIsStale(false);
    } catch {
      consecutiveFailuresRef.current += 1;
      if (consecutiveFailuresRef.current >= 2) {
        setIsStale(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAggregate();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchAggregate();
    }, AGGREGATE_POLL_MS);
    return () => clearInterval(timer);
  }, [fetchAggregate]);

  // Load admin-managed plant groups and keep the kiosk in sync with edits.
  const fetchPlantGroups = useCallback(async () => {
    try {
      const res = await fetch('/api/plant-groups');
      if (!res.ok) return;
      const json = (await res.json()) as {
        groups?: PlantGroup[];
        defaultGroupIds?: string[];
      };
      if (Array.isArray(json.groups)) {
        setPlantGroups(json.groups);
        setGroupsSynced(true);
      }
      setDefaultGroupIds(Array.isArray(json.defaultGroupIds) ? json.defaultGroupIds : []);
    } catch {
      // Retain last verified group definitions
    } finally {
      setGroupsInitialized(true);
    }
  }, []);

  useEffect(() => {
    if (!isInitialized || !user) return;
    void fetchPlantGroups();
  }, [isInitialized, user, fetchPlantGroups]);

  usePolling(fetchPlantGroups, {
    intervalMs: GROUPS_POLL_MS,
    enabled: isInitialized && Boolean(user),
  });

  const authorizedAccounts = useMemo(() => {
    const source =
      aggregate?.accounts && aggregate.accounts.length > 0 ? aggregate.accounts : contextAccounts;
    return filterTvAuthorizedAccounts(source, { isAdmin, isConsumer, user });
  }, [aggregate, contextAccounts, isAdmin, isConsumer, user]);

  // Groups visible to this session, and the plant tree restricted to the
  // selected groups. Fleet/account rollups are built from this scoped tree so
  // every KPI reflects only the chosen plants.
  const visibleGroups = useMemo(
    () => (isAdmin ? plantGroups : filterPlantGroupsForAccounts(plantGroups, authorizedAccounts)),
    [isAdmin, plantGroups, authorizedAccounts]
  );

  const groupOptions: TvScopeGroupOption[] = useMemo(
    () => visibleGroups.map((group) => ({ id: group.id, name: group.name })),
    [visibleGroups]
  );

  const visibleDefaultGroupIds = useMemo(() => {
    const available = new Set(groupOptions.map((group) => group.id));
    return defaultGroupIds.filter((id) => available.has(id));
  }, [defaultGroupIds, groupOptions]);

  // Apply the admin-managed TV default once, only when this kiosk has no
  // explicit ?groups= override or saved group selection.
  useEffect(() => {
    if (defaultAppliedRef.current) return;
    if (!groupsInitialized || !groupsSynced) return;
    defaultAppliedRef.current = true;
    if (groupSelectionExplicitRef.current || visibleDefaultGroupIds.length === 0) return;

    const same =
      visibleDefaultGroupIds.length === selectedGroupIds.length &&
      visibleDefaultGroupIds.every((id) => selectedGroupIds.includes(id));
    if (!same) {
      setSelectedGroupIds(visibleDefaultGroupIds);
      setActiveIndex(0);
      setElapsedMs(0);
    }
  }, [
    groupsInitialized,
    groupsSynced,
    visibleDefaultGroupIds,
    selectedGroupIds,
  ]);

  const groupScopeLabel = useMemo(
    () =>
      selectedGroupIds.length > 0
        ? getPlantGroupSelectionLabel(groupOptions, selectedGroupIds)
        : null,
    [groupOptions, selectedGroupIds]
  );

  const isGroupScoped = selectedGroupIds.length > 0;

  const selectedGroupPlantKeys = useMemo(
    () => resolveSelectedPlantGroupKeys(plantGroups, selectedGroupIds),
    [plantGroups, selectedGroupIds]
  );

  const groupScopedAccounts = useMemo(
    () => filterAccountsByPlantGroupKeys(authorizedAccounts, selectedGroupPlantKeys),
    [authorizedAccounts, selectedGroupPlantKeys]
  );

  // Dynamic Account & Station options for HUD scope filtering (respecting tenant isolation)
  const scopeAccountOptions: TvScopeAccountOption[] = useMemo(
    () =>
      groupScopedAccounts.map((acc) => ({
        id: acc.id,
        name: acc.name || acc.id,
      })),
    [groupScopedAccounts]
  );

  const scopeStationOptions: TvScopeStationOption[] = useMemo(() => {
    const targetAccs =
      filterAccountId !== 'ALL'
        ? groupScopedAccounts.filter((a) => a.id === filterAccountId)
        : groupScopedAccounts;

    const list: TvScopeStationOption[] = [];
    for (const acc of targetAccs) {
      for (const plant of acc.plants || []) {
        list.push({
          stationId: String(plant.stationId),
          stationName: plant.stationName || `Station ${plant.stationId}`,
          accountId: acc.id,
        });
      }
    }
    return list;
  }, [groupScopedAccounts, filterAccountId]);

  const baseSlides = useMemo(
    () =>
      buildTvSlides(groupScopedAccounts, aggregate?.nodes || [], {
        isConsumer,
        priorityStationId: brief?.priorityStationId,
        filterAccountId: filterAccountId !== 'ALL' ? filterAccountId : null,
        filterStationId: filterStationId !== 'ALL' ? filterStationId : null,
        groupLabel: groupScopeLabel,
      }),
    [
      groupScopedAccounts,
      aggregate?.nodes,
      isConsumer,
      brief?.priorityStationId,
      filterAccountId,
      filterStationId,
      groupScopeLabel,
    ]
  );

  // Grids mode reuses the original account slides but paginates their chart
  // grids to four stations per page. Build without a group label so the titles
  // remain "<account> · Account Total (All N Stations)" and
  // "<account> · Stations 7D Analytics"; the accounts are already group-scoped.
  const gridBaseSlides = useMemo(
    () =>
      buildTvSlides(groupScopedAccounts, aggregate?.nodes || [], {
        isConsumer,
        filterAccountId: null,
        filterStationId: null,
        includeSinglePlantAccounts: true,
      }),
    [groupScopedAccounts, aggregate?.nodes, isConsumer]
  );

  const gridSlides = useMemo(
    () => paginateAccountChartSlides(gridBaseSlides.filter(isTvAccountChartSlide)),
    [gridBaseSlides]
  );

  const slides = displayMode === 'grid' ? gridSlides : baseSlides;

  // Clamp activeIndex if slides count changes (e.g. scope filter or triage slide changes)
  useEffect(() => {
    if (slides.length > 0 && activeIndex >= slides.length) {
      setActiveIndex(0);
      setElapsedMs(0);
    }
  }, [slides.length, activeIndex]);

  // Fetch Gemini 3.5 grounded TV ticker brief every 5m scoped to selected Account/Station.
  // A multi-account group cannot be represented by the brief endpoint's single
  // account scope, so the ticker falls back to deterministic per-slide telemetry
  // rather than narrating plants outside the selected groups.
  const effectiveBriefAccountId =
    filterAccountId !== 'ALL'
      ? filterAccountId
      : (isConsumer || selectedGroupIds.length > 0) && groupScopedAccounts.length === 1
        ? groupScopedAccounts[0].id
        : undefined;
  const effectiveBriefStationId = filterStationId !== 'ALL' ? filterStationId : undefined;
  const briefSupportsGroupScope = selectedGroupIds.length === 0 || groupScopedAccounts.length <= 1;

  const briefScopeKey = `${filterAccountId}:${filterStationId}:${selectedGroupIds.join(',')}`;
  const briefScopeKeyRef = useRef<string>(briefScopeKey);

  const fetchBrief = useCallback(async () => {
    if (!isInitialized || !user || !briefSupportsGroupScope) return;
    const requestedScopeKey = briefScopeKeyRef.current;
    try {
      const qs = new URLSearchParams({ tariffRate: String(tariffRatePhp) });
      if (effectiveBriefAccountId) qs.set('accountId', effectiveBriefAccountId);
      if (effectiveBriefStationId) qs.set('stationId', effectiveBriefStationId);
      const res = await fetch(`/api/tv/brief?${qs.toString()}`);
      if (!res.ok) return;
      const json = (await res.json()) as TvBriefResult;
      if (json.headline && briefScopeKeyRef.current === requestedScopeKey) setBrief(json);
    } catch {
      // Retain previous brief or deterministic local summary
    }
  }, [
    isInitialized,
    user,
    tariffRatePhp,
    effectiveBriefAccountId,
    effectiveBriefStationId,
    briefSupportsGroupScope,
  ]);

  // Discard commentary produced for a previous scope when the group filter changes,
  // and ignore in-flight responses that belong to an older scope.
  useEffect(() => {
    briefScopeKeyRef.current = briefScopeKey;
    setBrief(null);
  }, [briefScopeKey]);

  useEffect(() => {
    void fetchBrief();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchBrief();
    }, BRIEF_POLL_MS);
    return () => clearInterval(timer);
  }, [fetchBrief]);

  // Dynamically load & cache real 7D harvest series per scope (Fleet, Account, or Station)
  const ensureWeeklySeriesForScope = useCallback(
    (scope: HistoryScope, force = false) => {
      if (!isInitialized || !user) return;
      const key = getTvScopeKey(scope);
      const cached = weeklyCacheRef.current[key];
      if (!force && cached && Date.now() - cached.ts < WEEKLY_SERIES_TTL_MS) {
        return;
      }
      if (weeklyInFlightRef.current.has(key)) return;

      setWeeklyLoadingKeys((prev) => ({ ...prev, [key]: true }));
      const qs = new URLSearchParams({
        range: 'WEEK',
        step: '5',
        part: 'period',
        date: getManilaToday(),
      });
      if (scope.accountId && scope.accountId !== 'ALL') {
        qs.set('accountId', scope.accountId);
      }
      if (scope.stationId && scope.stationId !== 'ALL') {
        qs.set('station_id', scope.stationId);
      }

      const url = `/api/deye/history?${qs.toString()}`;
      const promise = (async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const res = await fetch(url);
          if (res.status === 429 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 1_500));
            continue;
          }
          if (!res.ok) return;
          const json = (await res.json()) as { dailySeries?: DailyAnalyticsPoint[] | null };
          const nextSeries =
            Array.isArray(json.dailySeries) && json.dailySeries.length > 0
              ? json.dailySeries
              : null;
          const entry: WeeklyCacheEntry = { series: nextSeries, ts: Date.now() };
          weeklyCacheRef.current[key] = entry;
          setWeeklyByScope((prev) => ({ ...prev, [key]: entry }));
          return;
        }
      })()
        .catch(() => {
          // Retain last verified weekly series for this scope
        })
        .finally(() => {
          weeklyInFlightRef.current.delete(key);
          setWeeklyLoadingKeys((prev) => {
            if (!prev[key]) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        });

      weeklyInFlightRef.current.set(key, promise);
    },
    [isInitialized, user]
  );

  /**
   * Load the 7D series a slide needs. Account chart grids are backed by
   * station-scoped requests in group mode, so the account-wide scope (which
   * would include ungrouped plants) is intentionally skipped there.
   */
  const ensureWeeklyForSlide = useCallback(
    (slide: TvSlide) => {
      if (
        slide.kind === 'financial' &&
        !slide.account &&
        slide.groupPlantScopes &&
        slide.groupPlantScopes.length > 0
      ) {
        for (const scope of slide.groupPlantScopes) {
          ensureWeeklySeriesForScope(scope);
        }
        return;
      }

      const account =
        slide.kind === 'account'
          ? slide.account
          : slide.kind === 'financial' && slide.account
            ? slide.account
            : null;

      if (account) {
        for (const plant of account.plants) {
          ensureWeeklySeriesForScope({
            accountId: account.account.id,
            stationId: String(plant.plant.stationId),
          });
        }
        if (!isGroupScoped) ensureWeeklySeriesForScope(slide.scope);
        return;
      }

      if (
        slide.kind === 'financial' ||
        slide.kind === 'station' ||
        slide.kind === 'account' ||
        slide.kind === 'curve'
      ) {
        ensureWeeklySeriesForScope(slide.scope);
      }
    },
    [ensureWeeklySeriesForScope, isGroupScoped]
  );

  // Trigger weekly analytics load when displaying any chart-bearing slide.
  const currentSlide = slides[activeIndex] || null;
  useEffect(() => {
    if (!currentSlide) return;
    if (
      currentSlide.kind === 'financial' ||
      currentSlide.kind === 'station' ||
      currentSlide.kind === 'account' ||
      currentSlide.kind === 'curve'
    ) {
      ensureWeeklyForSlide(currentSlide);
    }
  }, [currentSlide, ensureWeeklyForSlide]);

  // Manila clock ticker + anti-burn-in pixel shift every 10 minutes
  useEffect(() => {
    const clockTimer = setInterval(() => {
      const p = getManilaNowParts();
      setManilaClock(`${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} PHT`);
    }, 15_000);

    const shiftTimer = setInterval(() => {
      setShiftIndex((prev) => (prev + 1) % SHIFT_OFFSETS.length);
    }, PIXEL_SHIFT_INTERVAL_MS);

    return () => {
      clearInterval(clockTimer);
      clearInterval(shiftTimer);
    };
  }, []);

  // Screen Wake Lock while TV slideshow is mounted and visible
  useEffect(() => {
    let sentinel: WakeLockSentinel | null = null;
    let active = true;

    const requestLock = async () => {
      try {
        if (
          typeof navigator !== 'undefined' &&
          'wakeLock' in navigator &&
          document.visibilityState === 'visible'
        ) {
          sentinel = await navigator.wakeLock.request('screen');
        }
      } catch {
        // Ignore browser WakeLock denial / unsupported environments
      }
    };

    void requestLock();
    const onVisible = () => {
      if (active && document.visibilityState === 'visible') {
        void requestLock();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, []);

  // Sync fullscreen state listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial without user gesture
    }
  }, []);

  const bumpHud = useCallback(() => {
    setHudVisible(true);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    if (hudHoldRef.current) return;
    idleTimerRef.current = setTimeout(() => {
      setHudVisible(false);
    }, HUD_IDLE_HIDE_MS);
  }, []);

  const hideHud = useCallback(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    // The dock keeps itself visible while any child has keyboard focus
    // (`focus-within`). Blur the hide button so the fade actually completes.
    if (typeof document !== 'undefined') {
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    }
    // Ignore the trailing pointer/key event from the same interaction so the
    // dock does not immediately reopen after being hidden.
    hudSuppressUntilRef.current = Date.now() + 1_000;
    setHudVisible(false);
  }, []);

  useEffect(() => {
    bumpHud();
    const onPointerOrKey = () => {
      if (Date.now() < hudSuppressUntilRef.current) return;
      bumpHud();
    };
    window.addEventListener('mousemove', onPointerOrKey);
    window.addEventListener('touchstart', onPointerOrKey, { passive: true });
    window.addEventListener('keydown', onPointerOrKey);
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      window.removeEventListener('mousemove', onPointerOrKey);
      window.removeEventListener('touchstart', onPointerOrKey);
      window.removeEventListener('keydown', onPointerOrKey);
    };
  }, [bumpHud]);

  const updateUrlScope = useCallback((nextAcc: string, nextSta: string) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (nextAcc && nextAcc !== 'ALL') {
      params.set('accountId', nextAcc);
    } else {
      params.delete('accountId');
    }
    if (nextSta && nextSta !== 'ALL') {
      params.set('stationId', nextSta);
    } else {
      params.delete('stationId');
    }
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
    window.history.replaceState(null, '', nextUrl);
  }, []);

  const updateUrlView = useCallback((mode: TvDisplayMode) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (mode === 'grid') {
      params.set('view', 'grid');
    } else {
      params.delete('view');
    }
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    try {
      localStorage.setItem(TV_VIEW_STORAGE_KEY, mode);
    } catch {
      // Storage access unavailable
    }
  }, []);

  const updateUrlPrices = useCallback((next: boolean) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (next) {
      params.set('prices', '1');
    } else {
      params.delete('prices');
    }
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    try {
      if (next) {
        localStorage.setItem(TV_PRICES_STORAGE_KEY, '1');
      } else {
        localStorage.removeItem(TV_PRICES_STORAGE_KEY);
      }
    } catch {
      // Storage access unavailable
    }
  }, []);

  const handleTogglePrices = useCallback(() => {
    const next = !showPrices;
    setShowPrices(next);
    updateUrlPrices(next);
  }, [showPrices, updateUrlPrices]);

  const updateUrlGroups = useCallback((nextGroupIds: string[]) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const serialized = serializePlantGroupIdsParam(nextGroupIds);
    if (serialized) {
      params.set('groups', serialized);
    } else {
      params.delete('groups');
    }
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    try {
      if (nextGroupIds.length > 0) {
        localStorage.setItem(TV_GROUPS_STORAGE_KEY, JSON.stringify(nextGroupIds));
      } else {
        localStorage.removeItem(TV_GROUPS_STORAGE_KEY);
      }
    } catch {
      // Storage access unavailable
    }
  }, []);

  // Drop selections whose group was deleted (or is no longer visible to this
  // session) so the slideshow never silently keeps a dead filter.
  useEffect(() => {
    if (!groupsInitialized || !groupsSynced || selectedGroupIds.length === 0) return;
    const availableIds = groupOptions.map((group) => group.id);
    const next = prunePlantGroupSelection(selectedGroupIds, availableIds);
    if (next.length === selectedGroupIds.length) return;
    setSelectedGroupIds(next);
    setActiveIndex(0);
    setElapsedMs(0);
    updateUrlGroups(next);
  }, [groupsInitialized, groupsSynced, groupOptions, selectedGroupIds, updateUrlGroups]);

  // Keep the account/station pins valid when the active group scope changes.
  useEffect(() => {
    if (filterAccountId !== 'ALL' && !groupScopedAccounts.some((a) => a.id === filterAccountId)) {
      setFilterAccountId('ALL');
      setFilterStationId('ALL');
      updateUrlScope('ALL', 'ALL');
    }
  }, [filterAccountId, groupScopedAccounts, updateUrlScope]);

  useEffect(() => {
    if (filterStationId === 'ALL') return;
    const stationExists = groupScopedAccounts.some((account) =>
      (account.plants || []).some((plant) => String(plant.stationId) === filterStationId)
    );
    if (!stationExists) {
      setFilterStationId('ALL');
      updateUrlScope(filterAccountId, 'ALL');
    }
  }, [filterStationId, filterAccountId, groupScopedAccounts, updateUrlScope]);

  const handleSelectAccount = useCallback(
    (nextAccountId: string) => {
      setFilterAccountId(nextAccountId);
      setFilterStationId('ALL');
      setSlideDirection('forward');
      setActiveIndex(0);
      setElapsedMs(0);
      updateUrlScope(nextAccountId, 'ALL');
    },
    [updateUrlScope]
  );

  const handleSelectStation = useCallback(
    (nextStationId: string) => {
      let nextAcc = filterAccountId;
      if (nextStationId !== 'ALL' && nextAcc === 'ALL') {
        const matchedStation = scopeStationOptions.find((s) => s.stationId === nextStationId);
        if (matchedStation) {
          nextAcc = matchedStation.accountId;
          setFilterAccountId(nextAcc);
        }
      }
      setFilterStationId(nextStationId);
      setSlideDirection('forward');
      setActiveIndex(0);
      setElapsedMs(0);
      updateUrlScope(nextAcc, nextStationId);
    },
    [filterAccountId, scopeStationOptions, updateUrlScope]
  );

  const handleToggleGroup = useCallback(
    (groupId: string) => {
      const next = selectedGroupIds.includes(groupId)
        ? selectedGroupIds.filter((id) => id !== groupId)
        : [...selectedGroupIds, groupId];
      setSelectedGroupIds(next);
      setSlideDirection('forward');
      setActiveIndex(0);
      setElapsedMs(0);
      updateUrlGroups(next);
    },
    [selectedGroupIds, updateUrlGroups]
  );

  const handleClearGroups = useCallback(() => {
    setSelectedGroupIds([]);
    setSlideDirection('forward');
    setActiveIndex(0);
    setElapsedMs(0);
    updateUrlGroups([]);
  }, [updateUrlGroups]);

  const handleSetDefaultGroups = useCallback(async () => {
    if (savingDefaultGroups) return;
    setSavingDefaultGroups(true);
    try {
      const visibleIds = new Set(groupOptions.map((group) => group.id));
      const defaultGroupIds = selectedGroupIds.filter((id) => visibleIds.has(id));
      const res = await fetch('/api/plant-groups/defaults', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultGroupIds }),
      });
      if (!res.ok) throw new Error(`default groups ${res.status}`);
      const json = (await res.json()) as { defaultGroupIds?: string[] };
      if (Array.isArray(json.defaultGroupIds)) {
        setDefaultGroupIds(json.defaultGroupIds);
      }
    } catch (error) {
      log.error('Failed saving TV default groups', { error });
    } finally {
      setSavingDefaultGroups(false);
    }
  }, [selectedGroupIds, groupOptions, savingDefaultGroups]);

  const handleToggleDisplayMode = useCallback(() => {
    const nextMode: TvDisplayMode = displayMode === 'grid' ? 'slides' : 'grid';
    setDisplayMode(nextMode);
    setSlideDirection('forward');
    setActiveIndex(0);
    setElapsedMs(0);
    updateUrlView(nextMode);
  }, [displayMode, updateUrlView]);

  const handleGroupMenuOpenChange = useCallback(
    (open: boolean) => {
      hudHoldRef.current = open;
      if (open) {
        if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
        setHudVisible(true);
      } else {
        bumpHud();
      }
    },
    [bumpHud]
  );

  const slidesRef = useRef<TvSlide[]>(slides);
  const activeIndexRef = useRef<number>(activeIndex);
  const elapsedRef = useRef<number>(0);
  const preloadedIndexRef = useRef<number>(-1);

  useEffect(() => {
    slidesRef.current = slides;
  }, [slides]);

  // Any navigation or scope change starts a fresh slide timer. Keeping the
  // elapsed clock in a ref prevents the interval effect from restarting (and
  // the clock from resetting) on every render.
  useEffect(() => {
    activeIndexRef.current = activeIndex;
    elapsedRef.current = 0;
    preloadedIndexRef.current = -1;
    setElapsedMs(0);
  }, [activeIndex, slides.length, displayMode, selectedGroupIds, intervalSec, filterAccountId, filterStationId]);

  const preloadSlide = useCallback(
    (slide: TvSlide | undefined) => {
      if (!slide) return;
      if (slide.kind === 'account') {
        ensureWeeklyForSlide(slide);
        const plants = slide.gridPlants ?? slide.account.plants;
        for (const plant of plants) {
          void loadScopedHistory(
            {
              accountId: slide.account.account.id,
              stationId: String(plant.plant.stationId),
            },
            getManilaToday(),
            false
          );
        }
        return;
      }
      if (slide.kind === 'financial') {
        ensureWeeklyForSlide(slide);
        return;
      }
      void loadScopedHistory(slide.scope, getManilaToday(), false);
    },
    [ensureWeeklyForSlide]
  );

  const goPrev = useCallback(() => {
    if (slides.length <= 1) return;
    const next = (activeIndex - 1 + slides.length) % slides.length;
    activeIndexRef.current = next;
    setSlideDirection('backward');
    setActiveIndex(next);
  }, [slides.length, activeIndex]);

  const goNext = useCallback(() => {
    if (slides.length <= 1) return;
    const next = (activeIndex + 1) % slides.length;
    activeIndexRef.current = next;
    setSlideDirection('forward');
    setActiveIndex(next);
  }, [slides.length, activeIndex]);

  const selectSlide = useCallback(
    (idx: number) => {
      if (idx < 0 || idx >= slides.length) return;
      activeIndexRef.current = idx;
      setSlideDirection(idx >= activeIndex ? 'forward' : 'backward');
      setActiveIndex(idx);
    },
    [slides.length, activeIndex]
  );

  // Auto-advance timer. State updates happen only in the interval callback,
  // never inside a state updater, so React can safely replay renders.
  useEffect(() => {
    if (paused || slides.length <= 1) return;
    const totalMs = intervalSec * 1000;
    const tickMs = 250;

    const timer = setInterval(() => {
      elapsedRef.current += tickMs;
      const currentSlides = slidesRef.current;
      if (currentSlides.length <= 1) return;

      const nextIndex = (activeIndexRef.current + 1) % currentSlides.length;
      if (
        totalMs - elapsedRef.current <= 4_000 &&
        preloadedIndexRef.current !== nextIndex
      ) {
        preloadedIndexRef.current = nextIndex;
        preloadSlide(currentSlides[nextIndex]);
      }

      if (elapsedRef.current >= totalMs) {
        const nextActive = (activeIndexRef.current + 1) % currentSlides.length;
        activeIndexRef.current = nextActive;
        elapsedRef.current = 0;
        preloadedIndexRef.current = -1;
        setSlideDirection('forward');
        setActiveIndex(nextActive);
        setElapsedMs(0);
        return;
      }

      setElapsedMs(Math.min(elapsedRef.current, totalMs));
    }, tickMs);

    return () => clearInterval(timer);
  }, [paused, intervalSec, slides.length, preloadSlide]);

  // Announce slide change after initial load for screen readers
  useEffect(() => {
    const current = slides[activeIndex];
    if (!current) return;
    if (!didMountSlideRef.current) {
      didMountSlideRef.current = true;
      return;
    }
    setAnnouncement(`Slide ${activeIndex + 1} of ${slides.length}: ${current.title}`);
  }, [activeIndex, slides]);

  // Keyboard shortcuts preserving native control behavior on buttons/links/inputs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (e.key === ' ') {
        if (tag === 'button' || tag === 'a') return;
        e.preventDefault();
        setPaused((p) => !p);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        hideHud();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goPrev, goNext, toggleFullscreen, hideHud]);

  const currentScopeKey = currentSlide ? getTvScopeKey(currentSlide.scope) : 'FLEET';

  // In group mode, account chart slides must total only the filtered plants.
  // Build that total from the already station-scoped 7D series instead of the
  // account-wide scope, which would include ungrouped plants.
  const scopedAccountWeeklySeries = useMemo(() => {
    if (!isGroupScoped || !currentSlide) return null;
    const account =
      currentSlide.kind === 'account'
        ? currentSlide.account
        : currentSlide.kind === 'financial'
          ? currentSlide.account
          : null;
    if (!account || account.plants.length < 2) return null;

    const seriesList: DailyAnalyticsPoint[][] = [];
    for (const plant of account.plants) {
      const key = getTvScopeKey({
        accountId: account.account.id,
        stationId: String(plant.plant.stationId),
      });
      if (weeklyLoadingKeys[key]) return null;
      const series = weeklyByScope[key]?.series;
      if (!series || series.length === 0) return null;
      seriesList.push(series);
    }
    if (seriesList.length !== account.plants.length) return null;
    return mergeTvDailySeries(seriesList);
  }, [isGroupScoped, currentSlide, weeklyByScope, weeklyLoadingKeys]);

  const groupPlantScopes =
    currentSlide?.kind === 'financial' && !currentSlide.account
      ? currentSlide.groupPlantScopes
      : undefined;

  const scopedGroupWeeklySeries = useMemo(() => {
    if (!isGroupScoped || !groupPlantScopes || groupPlantScopes.length === 0) return null;
    const seriesList: DailyAnalyticsPoint[][] = [];
    for (const scope of groupPlantScopes) {
      const key = getTvScopeKey(scope);
      if (weeklyLoadingKeys[key]) return null;
      const series = weeklyByScope[key]?.series;
      if (!series || series.length === 0) return null;
      seriesList.push(series);
    }
    return seriesList.length === groupPlantScopes.length ? mergeTvDailySeries(seriesList) : null;
  }, [isGroupScoped, groupPlantScopes, weeklyByScope, weeklyLoadingKeys]);

  const isAccountChartSlide =
    currentSlide?.kind === 'account' ||
    (currentSlide?.kind === 'financial' && Boolean(currentSlide.account));
  const isGroupFinancialSlide = isGroupScoped && Boolean(groupPlantScopes?.length);
  const effectiveWeeklySeries = isGroupFinancialSlide
    ? scopedGroupWeeklySeries
    : isGroupScoped && isAccountChartSlide
      ? scopedAccountWeeklySeries
      : (weeklyByScope[currentScopeKey]?.series ?? null);

  const effectiveWeeklyLoading = useMemo(() => {
    if (isGroupFinancialSlide && groupPlantScopes) {
      return groupPlantScopes.some((scope) => Boolean(weeklyLoadingKeys[getTvScopeKey(scope)]));
    }
    if (isGroupScoped && currentSlide?.kind === 'account') {
      return currentSlide.account.plants.some((plant) =>
        Boolean(
          weeklyLoadingKeys[
            getTvScopeKey({
              accountId: currentSlide.account.account.id,
              stationId: String(plant.plant.stationId),
            })
          ]
        )
      );
    }
    if (isGroupScoped && currentSlide?.kind === 'financial' && currentSlide.account) {
      return currentSlide.account.plants.some((plant) =>
        Boolean(
          weeklyLoadingKeys[
            getTvScopeKey({
              accountId: currentSlide.account!.account.id,
              stationId: String(plant.plant.stationId),
            })
          ]
        )
      );
    }
    return Boolean(weeklyLoadingKeys[currentScopeKey]);
  }, [
    isGroupScoped,
    isGroupFinancialSlide,
    groupPlantScopes,
    currentSlide,
    weeklyLoadingKeys,
    currentScopeKey,
  ]);

  const shift = SHIFT_OFFSETS[shiftIndex];
  const progressRatio = slides.length <= 1 ? 1 : elapsedMs / (intervalSec * 1000);
  const awaitingGroupScope =
    !groupsInitialized && (selectedGroupIds.length > 0 || displayMode === 'grid');
  const showInitialLoader = !scopeHydrated || awaitingGroupScope;
  const emptyStateHeading =
    displayMode === 'grid'
      ? selectedGroupIds.length > 0
        ? 'No Account Slides for Selected Groups'
        : 'No Account Slides Available'
      : selectedGroupIds.length > 0
        ? 'No Plants in Selected Groups'
        : 'No Authorized Stations';

  const ticker = useMemo(
    () =>
      getSlideTickerCommentary(
        currentSlide,
        tariffRatePhp,
        effectiveWeeklySeries,
        brief,
        exportCreditPhp,
        showPrices
      ),
    [currentSlide, tariffRatePhp, effectiveWeeklySeries, brief, exportCreditPhp, showPrices]
  );

  return (
    <main
      className="tv-stage-atmosphere tv-pixel-shift-surface relative flex h-dvh w-screen flex-col overflow-hidden bg-background text-foreground"
      style={{ translate: `${shift.x}px ${shift.y}px` }}
    >
      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>

      {showInitialLoader || (loading && slides.length === 0) ? (
        <div className="flex flex-1 min-h-0 items-center justify-center p-8">
          <div className="flex flex-col items-center gap-3 font-mono text-sm text-muted-foreground">
            <Tv size={36} className="text-primary animate-pulse" aria-hidden="true" />
            <span>Loading TV telemetry…</span>
          </div>
        </div>
      ) : !currentSlide ? (
        <div className="flex flex-1 min-h-0 items-center justify-center p-8">
          <div className="flex flex-col items-center gap-3 text-center">
            <AlertTriangle size={34} className="text-amber-500" aria-hidden="true" />
            <h1 className="text-xl font-bold text-foreground">{emptyStateHeading}</h1>
          </div>
        </div>
      ) : (
        <section
          aria-roledescription="carousel"
          aria-label="Solar telemetry slideshow"
          className="flex flex-1 min-h-0 w-full"
        >
          <TvSlideDeck
            key={currentSlide.id}
            slide={currentSlide}
            slideIndex={activeIndex}
            totalSlides={slides.length}
            direction={slideDirection}
            tariffRatePhp={tariffRatePhp}
            exportCreditPhp={exportCreditPhp}
            tariffLabel={tariffLabel}
            weeklySeries={effectiveWeeklySeries}
            weeklyLoading={effectiveWeeklyLoading}
            weeklySeriesByScope={weeklyByScope}
            weeklyLoadingKeys={weeklyLoadingKeys}
            showHeaderMeta={!hudVisible}
            showPrices={showPrices}
          />
        </section>
      )}

      <TvHudBar
        slides={slides}
        activeIndex={activeIndex}
        paused={paused}
        intervalSec={intervalSec}
        progressRatio={progressRatio}
        hudVisible={hudVisible}
        isFullscreen={isFullscreen}
        isStale={isStale}
        manilaClock={manilaClock}
        headline={ticker.headline}
        severity={ticker.severity}
        scopeAccountOptions={displayMode === 'grid' ? [] : scopeAccountOptions}
        scopeStationOptions={displayMode === 'grid' ? [] : scopeStationOptions}
        scopeGroupOptions={groupOptions}
        selectedAccountId={filterAccountId}
        selectedStationId={filterStationId}
        selectedGroupIds={selectedGroupIds}
        defaultGroupIds={visibleDefaultGroupIds}
        savingDefaultGroups={savingDefaultGroups}
        displayMode={displayMode}
        showPrices={showPrices}
        onSelectAccount={handleSelectAccount}
        onSelectStation={handleSelectStation}
        onToggleGroup={handleToggleGroup}
        onClearGroups={handleClearGroups}
        onSetDefaultGroups={isAdmin ? handleSetDefaultGroups : undefined}
        onGroupMenuOpenChange={handleGroupMenuOpenChange}
        onToggleDisplayMode={handleToggleDisplayMode}
        onTogglePrices={handleTogglePrices}
        onPrev={goPrev}
        onNext={goNext}
        onSelectSlide={selectSlide}
        onTogglePause={() => setPaused((p) => !p)}
        onChangeInterval={(sec) => {
          setIntervalSec(sec);
          setElapsedMs(0);
        }}
        onToggleFullscreen={toggleFullscreen}
        onHideHud={hideHud}
      />
    </main>
  );
}
