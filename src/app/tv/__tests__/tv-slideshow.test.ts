import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  TV_CHART_GRID_PAGE_SIZE,
  buildTvChartGridSlides,
  buildTvSlides,
  computeTvWeeklyProfitSummary,
  filterTvAuthorizedAccounts,
  getSlideTickerCommentary,
  getTvScopeKey,
  mergeTvDailySeries,
} from '../types';
import { TvSlideDeck } from '../components/TvSlideDeck';
import { DEFAULT_TV_INTERVAL_SEC, TvHudBar } from '../components/TvHudBar';
import {
  filterAccountsByPlantGroupKeys,
  resolveSelectedPlantGroupKeys,
  type PlantGroup,
} from '@/lib/plant-groups';
import type { AccountSummary, FleetMatrixNode } from '@/lib/types';

function makeMultiTenantFixture(): {
  accounts: AccountSummary[];
  nodes: FleetMatrixNode[];
} {
  const accounts: AccountSummary[] = [
    {
      id: 'acc-hanvin',
      directusId: '1',
      name: 'Hanvin Solar',
      email: 'hanvin@solar.local',
      isLive: true,
      stationCount: 2,
      deviceCount: 3,
      inverterCount: 2,
      loggerCount: 1,
      liveSolarPowerKw: 68.5,
      dailyYieldKwh: 302,
      gridPowerKw: -14.2,
      consumptionPowerKw: 82.7,
      capacityKw: 150,
      status: 'ONLINE',
      lastPingMs: 12,
      plants: [
        {
          stationId: 'st-101',
          stationName: 'Dagupan Main',
          installedCapacityKw: 100,
          liveSolarPowerKw: 48.5,
          dailyYieldKwh: 210,
          gridPowerKw: -14.2,
          consumptionPowerKw: 62.7,
          devices: [
            {
              deviceSn: 'INV-101',
              deviceType: 'INVERTER',
              name: 'Inv 101',
              model: 'SUN-100K',
              ratedKw: 100,
              status: 'ONLINE',
            },
          ],
        },
        {
          stationId: 'st-102',
          stationName: 'Hanvin Branch',
          installedCapacityKw: 50,
          liveSolarPowerKw: 20,
          dailyYieldKwh: 92,
          gridPowerKw: 0,
          consumptionPowerKw: 20,
          devices: [
            {
              deviceSn: 'INV-102',
              deviceType: 'INVERTER',
              name: 'Inv 102',
              model: 'SUN-50K',
              ratedKw: 50,
              status: 'ONLINE',
            },
          ],
        },
      ],
    },
    {
      id: 'acc-tenant-b',
      directusId: '2',
      name: 'Tenant Beta',
      email: 'beta@solar.local',
      isLive: true,
      stationCount: 1,
      deviceCount: 1,
      inverterCount: 1,
      loggerCount: 0,
      liveSolarPowerKw: 25,
      dailyYieldKwh: 95,
      capacityKw: 50,
      status: 'ONLINE',
      lastPingMs: 20,
      plants: [
        {
          stationId: 'st-202',
          stationName: 'Beta Plant',
          installedCapacityKw: 50,
          liveSolarPowerKw: 25,
          dailyYieldKwh: 95,
          devices: [
            {
              deviceSn: 'INV-202',
              deviceType: 'INVERTER',
              name: 'Inv 202',
              model: 'SUN-50K',
              ratedKw: 50,
              status: 'FAULT',
            },
          ],
        },
      ],
    },
    {
      id: 'acc-demo',
      name: 'Demo Fleet',
      isDemo: true,
      isLive: true,
      stationCount: 1,
      deviceCount: 0,
      inverterCount: 0,
      loggerCount: 0,
      liveSolarPowerKw: 10,
      dailyYieldKwh: 30,
      capacityKw: 20,
      status: 'ONLINE',
      lastPingMs: 5,
      plants: [],
    },
  ];

  const nodes: FleetMatrixNode[] = [
    {
      accountId: 'acc-hanvin',
      accountName: 'Hanvin Solar',
      stationId: 'st-101',
      stationName: 'Dagupan Main',
      deviceSn: 'INV-101',
      deviceType: 'INVERTER',
      model: 'SUN-100K',
      ratedKw: 100,
      liveSolarPowerKw: 48.5,
      dailyYieldKwh: 210,
      gridPowerKw: -14.2,
      consumptionPowerKw: 62.7,
      batterySoc: 0,
      mode: 'GRID',
      status: 'ONLINE',
      loggerStatus: 'ONLINE',
      isLive: true,
    },
    {
      accountId: 'acc-hanvin',
      accountName: 'Hanvin Solar',
      stationId: 'st-102',
      stationName: 'Hanvin Branch',
      deviceSn: 'INV-102',
      deviceType: 'INVERTER',
      model: 'SUN-50K',
      ratedKw: 50,
      liveSolarPowerKw: 20,
      dailyYieldKwh: 92,
      gridPowerKw: 0,
      consumptionPowerKw: 20,
      batterySoc: 0,
      mode: 'GRID',
      status: 'ONLINE',
      loggerStatus: 'ONLINE',
      isLive: true,
    },
    {
      accountId: 'acc-tenant-b',
      accountName: 'Tenant Beta',
      stationId: 'st-202',
      stationName: 'Beta Plant',
      deviceSn: 'INV-202',
      deviceType: 'INVERTER',
      model: 'SUN-50K',
      ratedKw: 50,
      liveSolarPowerKw: 25,
      dailyYieldKwh: 95,
      gridPowerKw: 0,
      consumptionPowerKw: 0,
      batterySoc: 0,
      mode: 'FAULT',
      status: 'FAULT',
      loggerStatus: 'OFFLINE',
      isLive: true,
    },
  ];

  return { accounts, nodes };
}

describe('TV Slideshow Mode View Model, Isolation & UI', () => {
  it('builds separated per-account and per-station analytics dynamically across all accounts', () => {
    const { accounts, nodes } = makeMultiTenantFixture();

    // Consumer scoped to healthy multi-station acc-hanvin:
    // Stations/Plants first (account-stations + per-station curves & 7D) -> Account rollup -> zero triage
    const consumerSlides = buildTvSlides([accounts[0]], nodes, { isConsumer: true });
    expect(consumerSlides.map((s) => s.kind)).toEqual([
      'account-stations',
      'station',
      'financial',
      'station',
      'financial',
      'account',
      'financial',
    ]);
    expect(consumerSlides.map((s) => getTvScopeKey(s.scope))).toEqual([
      'ACC:acc-hanvin',
      'STA:acc-hanvin:st-101',
      'STA:acc-hanvin:st-101',
      'STA:acc-hanvin:st-102',
      'STA:acc-hanvin:st-102',
      'ACC:acc-hanvin',
      'ACC:acc-hanvin',
    ]);

    // Admin sees Stations/Plants first -> Accounts -> Consolidated Fleet Summary -> Triage
    const adminSlides = buildTvSlides(accounts.slice(0, 2), nodes, {
      priorityStationId: 'st-202',
    });
    expect(adminSlides.map((s) => s.kind)).toEqual([
      'account-stations',
      'station',
      'financial',
      'station',
      'financial',
      'station',
      'financial',
      'account',
      'financial',
      'account',
      'financial',
      'overview',
      'curve',
      'financial',
      'triage',
    ]);

    const triage = adminSlides.find((s) => s.kind === 'triage');
    expect(triage?.kind).toBe('triage');
    if (triage && triage.kind === 'triage') {
      expect(triage.totalFaults).toBe(1);
      expect(triage.entries[0].stationId).toBe('st-202');
    }

    // Pinning to a single station isolates only that station's separated live + 7D + triage slides
    const singleStationSlides = buildTvSlides(accounts.slice(0, 2), nodes, {
      filterAccountId: 'acc-hanvin',
      filterStationId: 'st-101',
    });
    expect(singleStationSlides.map((s) => s.kind)).toEqual(['station', 'financial']);
    expect(singleStationSlides[1].scope).toEqual({
      accountId: 'acc-hanvin',
      stationId: 'st-101',
    });
  });

  it('strictly isolates consumer TV slides to authorized account and hides demo accounts', () => {
    const { accounts } = makeMultiTenantFixture();

    const consumerScoped = filterTvAuthorizedAccounts(accounts, {
      isAdmin: false,
      isConsumer: true,
      user: {
        id: 'u-1',
        email: 'hanvin@solar.local',
        role: 'consumer',
        accountId: 'acc-hanvin',
      },
    });
    expect(consumerScoped.map((a) => a.id)).toEqual(['acc-hanvin']);

    // Unassigned consumer never leaks another tenant's fleet
    const mismatched = filterTvAuthorizedAccounts(accounts, {
      isAdmin: false,
      isConsumer: true,
      user: {
        id: 'u-other',
        email: 'other@solar.local',
        role: 'consumer',
        accountId: 'acc-unknown',
      },
    });
    expect(mismatched).toEqual([]);
  });

  it('renders separated station slide, scope controls, PHP currency, and adaptive HUD', () => {
    const { accounts, nodes } = makeMultiTenantFixture();
    const slides = buildTvSlides(accounts.slice(0, 2), nodes);
    const stationSlide = slides.find((s) => s.kind === 'station' && s.scope.stationId === 'st-101');
    expect(stationSlide).toBeDefined();

    const slideHtml = renderToStaticMarkup(
      React.createElement(TvSlideDeck, {
        slide: stationSlide!,
        slideIndex: 6,
        totalSlides: slides.length,
        direction: 'backward',
        tariffRatePhp: 13.9,
        tariffLabel: 'DECORP',
        weeklySeries: null,
      })
    );
    expect(slideHtml).toContain('Dagupan Main');
    expect(slideHtml).toContain('Hanvin Solar');
    expect(slideHtml).not.toContain('INV-101');
    expect(slideHtml).toContain('Today Demand');
    expect(slideHtml).toContain('Today Grid Net');
    expect(slideHtml).toContain('PHP ');
    expect(slideHtml).toContain('aria-roledescription="slide"');
    expect(slideHtml).toContain('data-direction="backward"');
    expect(slideHtml).toContain('VOSOLAR');
    expect(slideHtml).toContain('from-amber-500 via-primary to-emerald-400');

    // Bottom ticker commentary updates dynamically per active slide instead of staying static
    const accSlide = slides.find((s) => s.kind === 'account')!;
    const accTicker = getSlideTickerCommentary(accSlide, 13.9, null, null);
    const staTicker = getSlideTickerCommentary(stationSlide!, 13.9, null, null);
    const triageSlide = slides.find((s) => s.kind === 'triage')!;
    const triageTicker = getSlideTickerCommentary(triageSlide, 13.9, null, null);
    expect(accTicker.headline).toContain('Hanvin Solar');
    expect(accTicker.headline).toContain('83%');
    expect(staTicker.headline).toContain('Dagupan Main');
    expect(staTicker.headline).toContain('77%');
    expect(triageTicker.severity).toBe('critical');
    expect(triageTicker.headline).toContain('Beta Plant');

    // Triage card should NOT badge the station itself as "Offline" when loggers/assets already report offline
    const loggerOnlyAccount = {
      ...accounts[0],
      plants: [
        {
          ...accounts[0].plants[0],
          devices: [
            ...accounts[0].plants[0].devices,
            {
              deviceSn: 'LOG-101',
              deviceType: 'LOGGER' as const,
              name: 'Logger 101',
              model: 'LSW-3',
              ratedKw: 0,
              status: 'OFFLINE' as const,
            },
          ],
        },
      ],
    };
    const loggerOnlyTriageSlides = buildTvSlides([loggerOnlyAccount], [nodes[0]], {
      isConsumer: true,
    });
    const loggerTriage = loggerOnlyTriageSlides.find((s) => s.kind === 'triage')!;
    expect(loggerTriage).toBeDefined();
    const triageHtml = renderToStaticMarkup(
      React.createElement(TvSlideDeck, {
        slide: loggerTriage,
        slideIndex: 0,
        totalSlides: 1,
        tariffRatePhp: 13.9,
        tariffLabel: 'DECORP',
        weeklySeries: null,
      })
    );
    expect(triageHtml).toContain('LOG-101');
    expect(triageHtml).toContain('LOGGER OFFLINE');
    expect(triageHtml).not.toContain('>Offline<');

    expect(DEFAULT_TV_INTERVAL_SEC).toBe(15);

    const hudHtml = renderToStaticMarkup(
      React.createElement(TvHudBar, {
        slides,
        activeIndex: 0,
        paused: false,
        intervalSec: DEFAULT_TV_INTERVAL_SEC,
        progressRatio: 0.5,
        hudVisible: true,
        isFullscreen: false,
        isStale: false,
        manilaClock: '14:25 PHT',
        headline: 'Hanvin Solar 68.5 kW live',
        severity: 'normal',
        scopeAccountOptions: [
          { id: 'acc-hanvin', name: 'Hanvin Solar' },
          { id: 'acc-tenant-b', name: 'Tenant Beta' },
        ],
        scopeStationOptions: [
          { stationId: 'st-101', stationName: 'Dagupan Main', accountId: 'acc-hanvin' },
          { stationId: 'st-102', stationName: 'Hanvin Branch', accountId: 'acc-hanvin' },
          { stationId: 'st-202', stationName: 'Beta Plant', accountId: 'acc-tenant-b' },
        ],
        selectedAccountId: 'ALL',
        selectedStationId: 'ALL',
        onSelectAccount: () => {},
        onSelectStation: () => {},
        onPrev: () => {},
        onNext: () => {},
        onSelectSlide: () => {},
        onTogglePause: () => {},
        onChangeInterval: () => {},
        onToggleFullscreen: () => {},
      })
    );
    expect(hudHtml).toContain('Pause slideshow');
    expect(hudHtml).not.toContain('aria-pressed');
    expect(hudHtml).toContain('Filter TV by account');
    expect(hudHtml).toContain('Filter TV by station');
    // 15 slides > 12 => adaptive select jump control in footer instead of overflowing dot list
    expect(hudHtml).toContain('1. Hanvin Solar · Stations');
    expect(hudHtml).toContain('Fleet Summary');

    // Paired Solar vs Demand profit comparison on financial slide & ticker
    const finSlide = slides.find((s) => s.kind === 'financial')!;
    const weeklySeriesFixture = [
      {
        date: '2026-11-17',
        dayLabel: 'Tue',
        solarYieldKwh: 200,
        loadDemandKwh: 250,
        selfConsumptionKwh: 160,
        batteryStoredKwh: 0,
        batteryDischargedKwh: 0,
        gridExportKwh: 40,
        gridImportKwh: 90,
        peakSolarKw: 48,
        performanceRatioPct: 82,
        specificYieldKwhKwp: 2.0,
        savingsUsd: 40,
        co2AvoidedKg: 142,
      },
    ];
    const profit = computeTvWeeklyProfitSummary(weeklySeriesFixture, 10, 5);
    expect(profit?.realizedProfitPhp).toBe(160 * 10 + 40 * 5);
    expect(profit?.demandOffsetPct).toBe(64);
    const finHtml = renderToStaticMarkup(
      React.createElement(TvSlideDeck, {
        slide: finSlide,
        slideIndex: 2,
        totalSlides: slides.length,
        tariffRatePhp: 10,
        exportCreditPhp: 5,
        tariffLabel: 'DECORP',
        weeklySeries: weeklySeriesFixture,
      })
    );
    expect(finHtml).toContain('Daily Solar vs. Facility Demand');
    expect(finHtml).toContain('64% offset');
    expect(finHtml).toContain('PHP 2,500 → PHP 900');
    const finTicker = getSlideTickerCommentary(finSlide, 10, weeklySeriesFixture, null, 5);
    expect(finTicker.headline).toContain('64% of 250 kWh demand offset');
  });

  it('hides the top control bar on idle state and restores it on activity', () => {
    const common = {
      slides: [] as [],
      activeIndex: 0,
      intervalSec: DEFAULT_TV_INTERVAL_SEC,
      progressRatio: 0.5,
      isFullscreen: false,
      isStale: false,
      manilaClock: '14:25 PHT',
      headline: 'Hanvin Solar 68.5 kW live',
      severity: 'normal' as const,
      onPrev: () => {},
      onNext: () => {},
      onSelectSlide: () => {},
      onTogglePause: () => {},
      onChangeInterval: () => {},
      onToggleFullscreen: () => {},
      onHideHud: () => {},
    };

    const visibleHtml = renderToStaticMarkup(
      React.createElement(TvHudBar, { ...common, paused: false, hudVisible: true })
    );
    expect(visibleHtml).toContain('opacity-100 translate-y-0');
    expect(visibleHtml).toContain('move pointer to show');

    const idleHtml = renderToStaticMarkup(
      React.createElement(TvHudBar, { ...common, paused: false, hudVisible: false })
    );
    expect(idleHtml).toContain('opacity-0 -translate-y-1.5 pointer-events-none');

    const hiddenWhilePausedHtml = renderToStaticMarkup(
      React.createElement(TvHudBar, { ...common, paused: true, hudVisible: false })
    );
    expect(hiddenWhilePausedHtml).toContain('opacity-0 -translate-y-1.5 pointer-events-none');
  });

  it('restricts slide deck and HUD controls to the selected plant groups', () => {
    const { accounts, nodes } = makeMultiTenantFixture();
    const group: PlantGroup = {
      id: 'pg_00000000-0000-4000-8000-000000000001',
      name: 'North Luzon',
      plants: [
        { accountId: 'acc-hanvin', stationId: 'st-101' },
        { accountId: 'acc-tenant-b', stationId: 'st-202' },
      ],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };

    const keys = resolveSelectedPlantGroupKeys([group], [group.id]);
    const scopedAccounts = filterAccountsByPlantGroupKeys(accounts.slice(0, 2), keys);
    const scopedSlides = buildTvSlides(scopedAccounts, nodes, { groupLabel: group.name });

    // Only grouped stations are represented (st-102 is excluded).
    const stationScopes = scopedSlides
      .filter((slide) => slide.kind === 'station')
      .map((slide) => slide.scope.stationId)
      .sort();
    expect(stationScopes).toEqual(['st-101', 'st-202']);

    expect(scopedSlides.some((slide) => slide.id.includes('st-102'))).toBe(false);

    // Group mode renders a live group overview plus correctly station-scoped
    // history slides. These accounts each have one filtered plant, so there is
    // no duplicate account chart slide; fleet history remains omitted.
    const overview = scopedSlides.find((slide) => slide.kind === 'overview');
    expect(overview?.title).toBe('North Luzon Summary');
    if (overview?.kind === 'overview') {
      expect(overview.liveSolarKw).toBeCloseTo(73.5, 1);
      expect(overview.plants.map((plant) => String(plant.plant.stationId)).sort()).toEqual([
        'st-101',
        'st-202',
      ]);
    }
    expect(scopedSlides.some((slide) => slide.id === 'fleet-curve')).toBe(false);
    expect(scopedSlides.some((slide) => slide.id === 'financial-fleet')).toBe(false);
    expect(scopedSlides.some((slide) => slide.kind === 'account')).toBe(false);

    // Cross-account groups keep a 7D bar slide, but it is backed by per-station
    // scopes so only grouped plants contribute.
    const groupFinancial = scopedSlides.find((slide) => slide.id === 'financial-group');
    expect(groupFinancial?.title).toBe('North Luzon · 7D');
    if (groupFinancial?.kind === 'financial') {
      expect(groupFinancial.account).toBeUndefined();
      expect(groupFinancial.groupPlantScopes).toEqual([
        { accountId: 'acc-hanvin', stationId: 'st-101' },
        { accountId: 'acc-tenant-b', stationId: 'st-202' },
      ]);
    }



    const hudCommon = {
      slides: scopedSlides,
      activeIndex: 0,
      paused: false,
      intervalSec: DEFAULT_TV_INTERVAL_SEC,
      progressRatio: 0.5,
      hudVisible: true,
      isFullscreen: false,
      isStale: false,
      manilaClock: '14:25 PHT',
      headline: 'Group scope active',
      severity: 'normal' as const,
      onPrev: () => {},
      onNext: () => {},
      onSelectSlide: () => {},
      onTogglePause: () => {},
      onChangeInterval: () => {},
      onToggleFullscreen: () => {},
    };

    const groupHudHtml = renderToStaticMarkup(
      React.createElement(TvHudBar, {
        ...hudCommon,
        scopeGroupOptions: [{ id: group.id, name: group.name }],
        selectedGroupIds: [group.id],
        onToggleGroup: () => {},
        onClearGroups: () => {},
      })
    );
    expect(groupHudHtml).toContain('Filter TV by plant group');
    expect(groupHudHtml).toContain('North Luzon');
    expect(groupHudHtml).toContain('aria-expanded="false"');

    const allPlantsHudHtml = renderToStaticMarkup(
      React.createElement(TvHudBar, {
        ...hudCommon,
        scopeGroupOptions: [{ id: group.id, name: group.name }],
        selectedGroupIds: [],
        onToggleGroup: () => {},
        onClearGroups: () => {},
      })
    );
    expect(allPlantsHudHtml).toContain('All Plants');
  });

  it('restores grouped account chart grids with per-plant scoping', () => {
    const { accounts, nodes } = makeMultiTenantFixture();
    const hanvin = accounts[0];
    const group: PlantGroup = {
      id: 'pg_00000000-0000-4000-8000-000000000031',
      name: 'Hanvin Pair',
      plants: [
        { accountId: 'acc-hanvin', stationId: 'st-101' },
        { accountId: 'acc-hanvin', stationId: 'st-102' },
      ],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const keys = resolveSelectedPlantGroupKeys([group], [group.id]);
    const filtered = filterAccountsByPlantGroupKeys([hanvin], keys);

    const slides = buildTvSlides(filtered, nodes, { groupLabel: group.name });
    expect(slides.map((slide) => slide.kind)).toEqual([
      'station',
      'financial',
      'station',
      'financial',
      'account',
      'financial',
      'overview',
    ]);
    expect(slides.some((slide) => slide.id === 'fleet-curve')).toBe(false);
    expect(slides.some((slide) => slide.id === 'financial-fleet')).toBe(false);

    const accountSlide = slides.find((slide) => slide.kind === 'account');
    expect(accountSlide?.title).toBe('Hanvin Solar · Hanvin Pair (2 Stations)');
    if (accountSlide?.kind === 'account') {
      expect(accountSlide.account.plants.map((plant) => plant.plant.stationName)).toEqual([
        'Dagupan Main',
        'Hanvin Branch',
      ]);
    }

    const financialAccountSlide = slides.find(
      (slide) => slide.kind === 'financial' && Boolean(slide.account)
    );
    expect(financialAccountSlide?.title).toBe('Hanvin Solar · Hanvin Pair · 7D');
    if (financialAccountSlide?.kind === 'financial') {
      expect(financialAccountSlide.account?.plants).toHaveLength(2);
      expect(financialAccountSlide.scope).toEqual({ accountId: 'acc-hanvin' });
    }

    const accountHtml = renderToStaticMarkup(
      React.createElement(TvSlideDeck, {
        slide: accountSlide!,
        slideIndex: 4,
        totalSlides: slides.length,
        tariffRatePhp: 13.9,
        tariffLabel: 'DECORP',
        weeklySeries: [
          {
            date: '2026-12-01',
            dayLabel: 'Tue',
            solarYieldKwh: 302,
            loadDemandKwh: 200,
            selfConsumptionKwh: 180,
            batteryStoredKwh: 0,
            batteryDischargedKwh: 0,
            gridExportKwh: 40,
            gridImportKwh: 20,
            peakSolarKw: 68.5,
            performanceRatioPct: 0,
            specificYieldKwhKwp: 0,
            savingsUsd: 0,
            co2AvoidedKg: 0,
          },
        ],
      })
    );
    expect(accountHtml).toContain('Dagupan Main');
    expect(accountHtml).toContain('Hanvin Branch');
    expect(accountHtml).toContain('Today Demand');
    expect(accountHtml).not.toContain('NaN');

    const hudHtml = renderToStaticMarkup(
      React.createElement(TvHudBar, {
        slides,
        activeIndex: 0,
        paused: false,
        intervalSec: DEFAULT_TV_INTERVAL_SEC,
        progressRatio: 0.5,
        hudVisible: true,
        isFullscreen: false,
        isStale: false,
        manilaClock: '14:25 PHT',
        headline: 'Hanvin Pair chart grids',
        severity: 'normal',
        scopeGroupOptions: [{ id: group.id, name: group.name }],
        selectedGroupIds: [group.id],
        displayMode: 'grid',
        onToggleGroup: () => {},
        onClearGroups: () => {},
        onToggleDisplayMode: () => {},
        onPrev: () => {},
        onNext: () => {},
        onSelectSlide: () => {},
        onTogglePause: () => {},
        onChangeInterval: () => {},
        onToggleFullscreen: () => {},
      })
    );
    expect(hudHtml).toContain('aria-pressed="true"');
    expect(hudHtml).toContain('Show only chart grids');
    expect(hudHtml).toContain('Grids');
  });

  it('merges station-scoped daily series into a correctly summed subset total', () => {
    const makePoint = (
      date: string,
      solarYieldKwh: number,
      loadDemandKwh: number,
      gridExportKwh: number
    ) => ({
      date,
      dayLabel: 'Tue',
      solarYieldKwh,
      loadDemandKwh,
      selfConsumptionKwh: solarYieldKwh - gridExportKwh,
      batteryStoredKwh: 1,
      batteryDischargedKwh: 2,
      gridExportKwh,
      gridImportKwh: loadDemandKwh - solarYieldKwh + gridExportKwh,
      peakSolarKw: solarYieldKwh / 2,
      performanceRatioPct: 80,
      specificYieldKwhKwp: 2,
      savingsUsd: 1,
      co2AvoidedKg: 10,
    });

    const merged = mergeTvDailySeries([
      [makePoint('2026-12-01', 100, 60, 20), makePoint('2026-12-02', 80, 50, 10)],
      [makePoint('2026-12-01', 50, 40, 5)],
      null,
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      date: '2026-12-01',
      solarYieldKwh: 150,
      loadDemandKwh: 100,
      selfConsumptionKwh: 125,
      batteryStoredKwh: 2,
      batteryDischargedKwh: 4,
      gridExportKwh: 25,
      peakSolarKw: 50,
      savingsUsd: 2,
      co2AvoidedKg: 20,
    });
    expect(merged[0].performanceRatioPct).toBe(0);
    expect(merged[0].specificYieldKwhKwp).toBe(0);
    expect(merged[1].solarYieldKwh).toBe(80);
  });

  it('paginates grouped chart grids in strict 2x2 pages without mixing groups', () => {
    const makePlant = (index: number) => ({
      stationId: `grid-${index}`,
      stationName: `Grid Plant ${index}`,
      installedCapacityKw: 50 + index,
      liveSolarPowerKw: 10 + index,
      dailyYieldKwh: 40 + index,
      consumptionPowerKw: 30 + index,
      gridPowerKw: index % 2 === 0 ? 2.5 : -1.5,
      batterySoc: 60,
      devices: [
        {
          deviceSn: `INV-GRID-${index}`,
          deviceType: 'INVERTER' as const,
          name: `Inverter ${index}`,
          model: 'SUN-50K',
          ratedKw: 50,
          status: index === 2 ? ('FAULT' as const) : ('ONLINE' as const),
        },
      ],
    });

    const accounts: AccountSummary[] = [
      {
        id: 'acc-grid',
        name: 'Grid Solar',
        isLive: true,
        stationCount: 7,
        deviceCount: 7,
        inverterCount: 7,
        loggerCount: 0,
        liveSolarPowerKw: 100,
        dailyYieldKwh: 400,
        capacityKw: 350,
        status: 'ONLINE',
        lastPingMs: 10,
        plants: Array.from({ length: 7 }, (_, index) => makePlant(index + 1)),
      },
    ];

    const groupA: PlantGroup = {
      id: 'pg_00000000-0000-4000-8000-000000000041',
      name: 'Group A',
      plants: [1, 2, 3, 4, 5].map((index) => ({
        accountId: 'acc-grid',
        stationId: `grid-${index}`,
      })),
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const groupB: PlantGroup = {
      id: 'pg_00000000-0000-4000-8000-000000000042',
      name: 'Group B',
      plants: [6, 7, 1].map((index) => ({
        accountId: 'acc-grid',
        stationId: `grid-${index}`,
      })),
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };

    const pages = buildTvChartGridSlides([groupA, groupB], [], accounts);
    expect(TV_CHART_GRID_PAGE_SIZE).toBe(4);
    expect(
      pages.map((page) => [
        page.groupName,
        page.chartType,
        page.plants.length,
        page.pageIndex,
        page.pageCount,
      ])
    ).toEqual([
      ['Group A', 'line', 4, 0, 2],
      ['Group A', 'line', 1, 1, 2],
      ['Group A', 'bar', 4, 0, 2],
      ['Group A', 'bar', 1, 1, 2],
      ['Group B', 'line', 2, 0, 1],
      ['Group B', 'bar', 2, 0, 1],
    ]);

    // The fifth Group A plant is alone on page 2.
    const groupAPageTwo = pages.find(
      (page) => page.groupName === 'Group A' && page.chartType === 'line' && page.pageIndex === 1
    );
    expect(groupAPageTwo?.plants.map((plant) => plant.plant.stationId)).toEqual(['grid-5']);

    // No page mixes groups. Group B's duplicate grid-1 plant is deduplicated.
    expect(pages.every((page) => page.plants.every((plant) => plant.plant.stationId !== 'grid-1' || page.groupName === 'Group A'))).toBe(true);
    expect(groupAPageTwo?.plants.length).toBe(1);

    // Selection order drives page order.
    const selectedOrder = buildTvChartGridSlides(
      [groupA, groupB],
      [groupB.id, groupA.id],
      accounts
    );
    expect(selectedOrder[0].groupName).toBe('Group B');

    // Strict 2x2 markup and grouped page metadata.
    const linePage = pages[0];
    const lineHtml = renderToStaticMarkup(
      React.createElement(TvSlideDeck, {
        slide: linePage,
        slideIndex: 0,
        totalSlides: pages.length,
        tariffRatePhp: 13.9,
        tariffLabel: 'DECORP',
        weeklySeries: null,
      })
    );
    expect(lineHtml).toContain('grid-cols-2');
    expect(lineHtml).toContain('grid-rows-2');
    expect(lineHtml).toContain('GROUPED LINE CHART GRID');
    expect(lineHtml).toContain('Grid Plant 1');
    expect(lineHtml).toContain('Grid Plant 4');
    expect(lineHtml).not.toContain('Grid Plant 5');
    expect(lineHtml).not.toContain('NaN');

    const wallTicker = getSlideTickerCommentary(linePage, 13.9, null, null);
    expect(wallTicker.headline).toContain('Group A');
    expect(wallTicker.headline).toContain('4 of 5 plants');
    expect(wallTicker.severity).toBe('critical');

    const barPage = pages.find(
      (page) => page.groupName === 'Group A' && page.chartType === 'bar' && page.pageIndex === 0
    )!;
    const barHtml = renderToStaticMarkup(
      React.createElement(TvSlideDeck, {
        slide: barPage,
        slideIndex: 2,
        totalSlides: pages.length,
        tariffRatePhp: 13.9,
        tariffLabel: 'DECORP',
        weeklySeries: null,
        weeklySeriesByScope: {},
        weeklyLoadingKeys: {},
      })
    );
    expect(barHtml).toContain('GROUPED 7D BAR GRID');
    expect(barHtml).toContain('Grid Plant 1');
    expect(barHtml).toContain('No 7D telemetry');
    expect(barHtml).not.toContain('NaN');
  });

  it('gates monetary readouts behind the Prices option', () => {
    const { accounts, nodes } = makeMultiTenantFixture();
    const slides = buildTvSlides(accounts.slice(0, 2), nodes);
    const financial = slides.find((slide) => slide.kind === 'financial' && !slide.account);
    expect(financial).toBeDefined();

    const weekly = [
      {
        date: '2026-12-01',
        dayLabel: 'Tue',
        solarYieldKwh: 302,
        loadDemandKwh: 200,
        selfConsumptionKwh: 180,
        batteryStoredKwh: 0,
        batteryDischargedKwh: 0,
        gridExportKwh: 40,
        gridImportKwh: 20,
        peakSolarKw: 68.5,
        performanceRatioPct: 0,
        specificYieldKwhKwp: 0,
        savingsUsd: 0,
        co2AvoidedKg: 0,
      },
    ];

    const deckProps = {
      slide: financial!,
      slideIndex: 0,
      totalSlides: slides.length,
      tariffRatePhp: 13.9,
      tariffLabel: 'DECORP',
      weeklySeries: weekly,
    };

    const withPrices = renderToStaticMarkup(
      React.createElement(TvSlideDeck, { ...deckProps, showPrices: true })
    );
    expect(withPrices).toContain('PHP');
    expect(withPrices).toContain('Baseline → Grid Bill');

    const withoutPrices = renderToStaticMarkup(
      React.createElement(TvSlideDeck, { ...deckProps, showPrices: false })
    );
    expect(withoutPrices).not.toContain('PHP');
    expect(withoutPrices).not.toContain('Baseline → Grid Bill');
    expect(withoutPrices).toContain('7-Day Solar Harvest');
    expect(withoutPrices).toContain('kWh');

    const station = slides.find((slide) => slide.kind === 'station');
    expect(station).toBeDefined();
    const energyTicker = getSlideTickerCommentary(station!, 13.9, null, null, 0, false);
    expect(energyTicker.headline).not.toContain('PHP');
    expect(energyTicker.headline).toContain('kWh');

    const hudHtml = renderToStaticMarkup(
      React.createElement(TvHudBar, {
        slides,
        activeIndex: 0,
        paused: false,
        intervalSec: DEFAULT_TV_INTERVAL_SEC,
        progressRatio: 0.5,
        hudVisible: true,
        isFullscreen: false,
        isStale: false,
        manilaClock: '14:25 PHT',
        headline: 'Energy harvest view',
        severity: 'normal',
        showPrices: false,
        onTogglePrices: () => {},
        onPrev: () => {},
        onNext: () => {},
        onSelectSlide: () => {},
        onTogglePause: () => {},
        onChangeInterval: () => {},
        onToggleFullscreen: () => {},
      })
    );
    expect(hudHtml).toContain('Prices');
    expect(hudHtml).toContain('aria-pressed="false"');
  });

  it('excludes internal zero-plant admin login rows while keeping real admin-owned solar accounts', () => {
    const { accounts } = makeMultiTenantFixture();
    const withInternalAdmin: AccountSummary[] = [
      { ...accounts[0], admin: true },
      {
        id: 'db-2',
        directusId: '2',
        name: 'admin',
        email: 'admin',
        admin: true,
        isLive: false,
        stationCount: 0,
        deviceCount: 0,
        inverterCount: 0,
        loggerCount: 0,
        liveSolarPowerKw: 0,
        dailyYieldKwh: 0,
        capacityKw: 0,
        status: 'OFFLINE',
        lastPingMs: 0,
        plants: [],
      },
    ];

    const authorized = filterTvAuthorizedAccounts(withInternalAdmin, {
      isAdmin: true,
      isConsumer: false,
      user: null,
    });

    expect(authorized.map((a) => a.id)).toEqual(['acc-hanvin']);
    const slides = buildTvSlides(authorized, []);
    expect(slides.some((s) => s.id.includes('db-2'))).toBe(false);
  });
});
