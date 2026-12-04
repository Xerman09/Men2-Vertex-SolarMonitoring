import { describe, expect, it } from 'vitest';
import {
  appendSolarmanFleet,
  getSolarmanSnapshot,
  isSolarmanEnabled,
  type SolarmanReader,
} from '../solarman-fleet';
import type { AggregatedFleetSummary, AccountSummary, FleetMatrixNode } from '../types';
import type { SolarmanDevice, SolarmanFlow, SolarmanPlant } from '../solarman-client';

// Synthetic fixtures only: this repository is mirrored publicly.
const PLANT: SolarmanPlant = { id: 'plant-1', name: 'Plant One', isGroup: true, status: 1 };

function device(overrides: Partial<SolarmanDevice> = {}): SolarmanDevice {
  return {
    id: 'device-1',
    sn: 'SN-DEMO-0001',
    name: 'Demo Inverter',
    model: 'SE 6KHB-D1/LV-ECO',
    status: 1,
    isAliyun: true,
    isHybrid: true,
    firmware: 'DEMO-FW-0001',
    protocolVersion: '8',
    todayKwh: 18,
    totalKwh: 110,
    outputPowerW: 1525,
    ...overrides,
  };
}

function flow(overrides: Partial<SolarmanFlow> = {}): SolarmanFlow {
  return {
    pvPowerW: 1525,
    loadPowerW: 395,
    gridPowerW: 0,
    batteryPowerW: -1130,
    epsPowerW: 0,
    generatorPowerW: 0,
    acCoupledPowerW: null,
    capacityMode: 0,
    batterySocPct: 85,
    batteryVoltageV: 54,
    workMode: 0,
    statusBits: [],
    display: '000_110000_1_02',
    ...overrides,
  };
}

function reader(overrides: Partial<SolarmanReader> = {}): SolarmanReader {
  return {
    login: async () => 'demo-token',
    listPlants: async () => [PLANT],
    listDevices: async () => [device()],
    getFlow: async () => flow(),
    ...overrides,
  };
}

const DEYE_ACCOUNT: AccountSummary = {
  id: 'men2-facility-1',
  name: 'MEN2 Facility 1',
  isLive: true,
  stationCount: 1,
  deviceCount: 1,
  inverterCount: 1,
  loggerCount: 0,
  liveSolarPowerKw: 50,
  dailyYieldKwh: 300,
  capacityKw: 120,
  status: 'ONLINE',
  lastPingMs: 120,
  plants: [],
};

const DEYE_NODE: FleetMatrixNode = {
  accountId: 'men2-facility-1',
  accountName: 'MEN2 Facility 1',
  stationName: 'Facility 1',
  stationId: 'SP_01',
  deviceSn: '2209X000000',
  deviceType: 'INVERTER',
  model: 'SUN-120K-SG01HP3',
  liveSolarPowerKw: 50,
  batterySoc: 60,
  mode: 'PEAK_SHAVING',
  status: 'ONLINE',
  isLive: true,
};

function baseSummary(): AggregatedFleetSummary {
  return {
    totalAccounts: 1,
    activeAccounts: 1,
    totalPlants: 1,
    totalInverters: 1,
    totalLoggers: 0,
    totalCapacityKw: 120,
    totalSolarPowerKw: 50,
    totalDailyYieldKwh: 300,
    totalLifetimeYieldMwh: 100,
    avgBatterySoc: 60,
    totalBatteryPowerKw: -2,
    netGridPowerKw: 10,
    totalLoadPowerKw: 40,
    accounts: [DEYE_ACCOUNT],
    nodes: [DEYE_NODE],
    isLive: true,
    lastUpdated: '2026-12-04T00:00:00.000Z',
  };
}

const ENABLED_ENV = {
  SOLARMAN_ENABLED: 'true',
  SOLARMAN_USERNAMES: 'acct-one,acct-two',
  SOLARMAN_PASSWORD: 'shared-secret',
};

describe('isSolarmanEnabled', () => {
  it('defaults to disabled', () => {
    expect(isSolarmanEnabled({})).toBe(false);
    expect(isSolarmanEnabled({ SOLARMAN_USERNAMES: 'acct-one' })).toBe(false);
    expect(isSolarmanEnabled({ SOLARMAN_ENABLED: 'false', SOLARMAN_USERNAMES: 'acct-one' })).toBe(false);
  });

  it('requires accounts as well as the flag', () => {
    expect(isSolarmanEnabled({ SOLARMAN_ENABLED: 'true' })).toBe(false);
    expect(isSolarmanEnabled({ SOLARMAN_ENABLED: '1', SOLARMAN_USERNAMES: 'acct-one' })).toBe(true);
    expect(isSolarmanEnabled({ SOLARMAN_ENABLED: 'YES', SOLARMAN_USERNAME: 'acct-one' })).toBe(true);
  });
});

describe('appendSolarmanFleet — disabled path', () => {
  it('returns the very same object, so the Deye fleet is untouched', async () => {
    const summary = baseSummary();
    const first = await appendSolarmanFleet(summary, { env: {}, reader: reader() });
    expect(first).toBe(summary); // identity, not a copy

    const second = await appendSolarmanFleet(summary, {
      env: { SOLARMAN_ENABLED: 'false', SOLARMAN_USERNAMES: 'acct-one', SOLARMAN_PASSWORD: 'x' },
      reader: reader(),
    });
    expect(second).toBe(summary);
    expect(second.accounts).toHaveLength(1);
    expect(second.totalAccounts).toBe(1);
  });

  it('stays disabled when no password is available', async () => {
    const summary = baseSummary();
    const result = await appendSolarmanFleet(summary, {
      env: { SOLARMAN_ENABLED: 'true', SOLARMAN_USERNAMES: 'acct-one' },
    });
    expect(result).toBe(summary);
  });
});

describe('appendSolarmanFleet — enabled path', () => {
  it('appends accounts and nodes and recomputes the roll-up totals', async () => {
    const summary = baseSummary();
    const merged = await appendSolarmanFleet(summary, {
      env: { ...ENABLED_ENV, SOLARMAN_USERNAMES: 'acct-one' },
      reader: reader(),
      now: new Date('2026-12-04T08:00:00.000Z'),
    });

    expect(merged).not.toBe(summary);
    // Deye content preserved verbatim
    expect(merged.accounts).toContain(DEYE_ACCOUNT);
    expect(merged.nodes).toContain(DEYE_NODE);
    // SolarTouch appended
    expect(merged.accounts).toHaveLength(2);
    expect(merged.nodes).toHaveLength(2);
    expect(merged.accounts[1].id).toBe('solarman:acct-one');
    // Totals add up
    expect(merged.totalAccounts).toBe(2);
    expect(merged.activeAccounts).toBe(2);
    expect(merged.totalCapacityKw).toBe(126);
    expect(merged.totalSolarPowerKw).toBeCloseTo(51.525);
    expect(merged.totalDailyYieldKwh).toBe(318);
    // SOC averages the visible nodes (60 and 85)
    expect(merged.avgBatterySoc).toBeCloseTo(72.5, 1);
    expect(merged.lastUpdated).toBe('2026-12-04T08:00:00.000Z');
  });

  it('degrades a failing account to OFFLINE without throwing', async () => {
    const merged = await appendSolarmanFleet(baseSummary(), {
      env: { ...ENABLED_ENV, SOLARMAN_USERNAMES: 'acct-one' },
      reader: reader({
        login: async () => {
          throw new Error('boom');
        },
      }),
    });

    expect(merged.accounts).toHaveLength(2);
    expect(merged.accounts[1]).toMatchObject({ id: 'solarman:acct-one', status: 'OFFLINE', isLive: false });
    expect(merged.nodes).toHaveLength(1); // Deye node still there, no SolarTouch rows
    expect(merged.totalAccounts).toBe(2);
  });

  it('honours the account filter', async () => {
    const none = await appendSolarmanFleet(baseSummary(), {
      env: ENABLED_ENV,
      reader: reader(),
      accountIds: ['something-else'],
    });
    expect(none.accounts).toHaveLength(1);

    const one = await appendSolarmanFleet(baseSummary(), {
      env: ENABLED_ENV,
      reader: reader(),
      accountIds: ['solarman:acct-two'],
    });
    expect(one.accounts).toHaveLength(2);
    expect(one.accounts[1].id).toBe('solarman:acct-two');
  });

  it('survives a missing flow reading', async () => {
    const merged = await appendSolarmanFleet(baseSummary(), {
      env: { ...ENABLED_ENV, SOLARMAN_USERNAMES: 'acct-one' },
      reader: reader({
        getFlow: async () => {
          throw new Error('no live reading');
        },
      }),
    });
    expect(merged.nodes).toHaveLength(2);
    expect(merged.nodes[1].batterySoc).toBe(0);
    expect(merged.nodes[1].liveSolarPowerKw).toBeCloseTo(1.525); // falls back to the device value
  });

  it('tags appended accounts as solarman so views can differentiate them', async () => {
    const merged = await appendSolarmanFleet(baseSummary(), {
      env: { ...ENABLED_ENV, SOLARMAN_USERNAMES: 'acct-one' },
      reader: reader(),
    });
    expect(merged.accounts[1].provider).toBe('solarman');
    expect(merged.accounts[0].provider).toBeUndefined(); // Deye row left exactly as it was
  });
});

describe('getSolarmanSnapshot', () => {
  it('is empty while the provider is disabled', async () => {
    const snapshot = await getSolarmanSnapshot({ env: {}, reader: reader() });
    expect(snapshot).toEqual({ accounts: [], nodes: [], fetchedAt: 0 });
  });

  it('exposes plants and nodes for the accounts surface', async () => {
    const snapshot = await getSolarmanSnapshot({
      env: { ...ENABLED_ENV, SOLARMAN_USERNAMES: 'acct-one' },
      reader: reader(),
    });
    expect(snapshot.accounts).toHaveLength(1);
    expect(snapshot.accounts[0].plants).toHaveLength(1);
    expect(snapshot.accounts[0].plants[0].stationId).toBe('plant-1');
    expect(snapshot.accounts[0].plants[0].devices[0].deviceSn).toBe('SN-DEMO-0001');
    expect(snapshot.nodes[0].stationName).toBe('Plant One');
    expect(snapshot.fetchedAt).toBeGreaterThan(0);
  });

  it('does not cache when a reader is injected (tests always see fresh data)', async () => {
    let logins = 0;
    const counting = reader({
      login: async () => {
        logins += 1;
        return 'demo-token';
      },
    });
    const env = { ...ENABLED_ENV, SOLARMAN_USERNAMES: 'acct-one' };
    await getSolarmanSnapshot({ env, reader: counting });
    await getSolarmanSnapshot({ env, reader: counting });
    expect(logins).toBe(2);
  });
});
