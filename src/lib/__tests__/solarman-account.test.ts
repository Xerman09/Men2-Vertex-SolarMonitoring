import { describe, expect, it } from 'vitest';
import {
  parseRatedKw,
  solarmanAccountsFromEnv,
  toAccountSummary,
  toDeviceStatus,
  toFleetNodes,
  toPlantInfo,
  type SolarmanAccountConfig,
  type SolarmanPlantSnapshot,
} from '../solarman-account';
import type { SolarmanDevice, SolarmanFlow, SolarmanPlant } from '../solarman-client';

// Synthetic fixtures only: this repository is mirrored publicly.
const ACCOUNT: SolarmanAccountConfig = {
  id: 'solarman:acct-demo-1',
  name: 'acct-demo-1',
  enabled: true,
  provider: 'solarman',
  username: 'acct-demo-1',
};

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

describe('solarmanAccountsFromEnv', () => {
  it('parses, trims and de-duplicates the username list', () => {
    const accounts = solarmanAccountsFromEnv({
      SOLARMAN_USERNAMES: ' acct-one , acct-two,, ACCT-ONE ',
    });
    expect(accounts.map((account) => account.username)).toEqual(['acct-one', 'acct-two']);
    expect(accounts[0]).toMatchObject({
      id: 'solarman:acct-one',
      enabled: true,
      provider: 'solarman',
    });
  });

  it('falls back to the singular variable and never embeds a password', () => {
    const accounts = solarmanAccountsFromEnv({ SOLARMAN_USERNAME: 'solo' });
    expect(accounts).toHaveLength(1);
    expect(JSON.stringify(accounts)).not.toMatch(/password/i);
  });

  it('returns nothing when unconfigured', () => {
    expect(solarmanAccountsFromEnv({})).toEqual([]);
    expect(solarmanAccountsFromEnv({ SOLARMAN_USERNAMES: ' , ' })).toEqual([]);
  });
});

describe('parseRatedKw', () => {
  it('reads the rating out of the model name', () => {
    expect(parseRatedKw('SE 6KHB-D1/LV-ECO')).toBe(6);
    expect(parseRatedKw('SUN-5K-SG03LP1')).toBe(5);
    expect(parseRatedKw('SUN-120K-SG01HP3')).toBe(120);
    expect(parseRatedKw('SUN-12.5K-G')).toBe(12.5);
  });

  it('returns 0 when the model states no rating', () => {
    expect(parseRatedKw('PV 3000E-V')).toBe(0);
    expect(parseRatedKw('')).toBe(0);
  });
});

describe('toDeviceStatus', () => {
  it('maps the platform status codes', () => {
    expect(toDeviceStatus(1)).toBe('ONLINE');
    expect(toDeviceStatus(2)).toBe('STANDBY');
    expect(toDeviceStatus(3)).toBe('FAULT');
    expect(toDeviceStatus(4)).toBe('OFFLINE');
    expect(toDeviceStatus(0)).toBe('OFFLINE');
  });
});

describe('toPlantInfo', () => {
  it('falls back to device totals when plant totals are absent', () => {
    const plant = toPlantInfo({ plant: PLANT, devices: [device({ todayKwh: 18 })] });
    expect(plant.stationId).toBe('plant-1');
    expect(plant.dailyYieldKwh).toBe(18);
    expect(plant.installedCapacityKw).toBe(6);
    expect(plant.devices[0]).toMatchObject({ deviceSn: 'SN-DEMO-0001', status: 'ONLINE' });
  });

  it('prefers the plant totals and derives SOC from the flow', () => {
    const plant = toPlantInfo({
      plant: PLANT,
      devices: [device()],
      flows: { 'SN-DEMO-0001': flow({ batterySocPct: 85 }) },
      totals: { goodsId: 'SN-DEMO-0001', type: '4', pvTodayKwh: 19, pvTotalKwh: 113, loadTodayKwh: 10, loadTotalKwh: 149, incomeToday: 192, incomeTotal: 1320 },
    });
    expect(plant.dailyYieldKwh).toBe(19);
    expect(plant.batterySoc).toBe(85);
    expect(plant.liveSolarPowerKw).toBeCloseTo(1.525);
  });
});

describe('toAccountSummary', () => {
  const snapshot: SolarmanPlantSnapshot = {
    plant: PLANT,
    devices: [device()],
    flows: { 'SN-DEMO-0001': flow() },
    totals: { goodsId: 'SN-DEMO-0001', type: '4', pvTodayKwh: 19, pvTotalKwh: 113, loadTodayKwh: 10, loadTotalKwh: 149, incomeToday: 192, incomeTotal: 1320 },
  };

  it('aggregates the fleet-facing numbers in kW and flips the battery sign', () => {
    const summary = toAccountSummary(ACCOUNT, [snapshot]);
    expect(summary).toMatchObject({
      id: 'solarman:acct-demo-1',
      stationCount: 1,
      deviceCount: 1,
      inverterCount: 1,
      loggerCount: 0,
      capacityKw: 6,
      dailyYieldKwh: 19,
      isLive: true,
      status: 'ONLINE',
    });
    expect(summary.liveSolarPowerKw).toBeCloseTo(1.525);
    // Deye reports charging as negative watts; DSM wants positive = charging.
    expect(summary.batteryPowerKw).toBeCloseTo(1.13);
    expect(summary.consumptionPowerKw).toBeCloseTo(0.395);
    expect(summary.gridPowerKw).toBeCloseTo(0);
    expect(summary.batterySoc).toBe(85);
  });

  it('reports ALARM when any device faults and OFFLINE when none is reachable', () => {
    const faulted = toAccountSummary(ACCOUNT, [
      { plant: PLANT, devices: [device({ status: 3 })] },
    ]);
    expect(faulted.status).toBe('ALARM');

    const offline = toAccountSummary(ACCOUNT, [
      { plant: PLANT, devices: [device({ status: 4 })] },
    ]);
    expect(offline.status).toBe('OFFLINE');
    expect(offline.isLive).toBe(false);
  });

  it('sums across plants', () => {
    const second: SolarmanPlantSnapshot = {
      plant: { ...PLANT, id: 'plant-2' },
      devices: [device({ sn: 'SN-DEMO-0002', todayKwh: 12, model: 'SUN-5K-SG03LP1' })],
    };
    const summary = toAccountSummary(ACCOUNT, [snapshot, second]);
    expect(summary.stationCount).toBe(2);
    expect(summary.deviceCount).toBe(2);
    expect(summary.capacityKw).toBe(11);
    expect(summary.dailyYieldKwh).toBe(31);
  });

  it('omits flow-derived fields when no reading exists', () => {
    const summary = toAccountSummary(ACCOUNT, [{ plant: PLANT, devices: [device()] }]);
    expect(summary.gridPowerKw).toBeUndefined();
    expect(summary.batterySoc).toBeUndefined();
    expect(summary.batteryPowerKw).toBeUndefined();
  });
});

describe('toFleetNodes', () => {
  it('emits one node per inverter with live values', () => {
    const nodes = toFleetNodes(ACCOUNT, [
      { plant: PLANT, devices: [device()], flows: { 'SN-DEMO-0001': flow() } },
    ]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({
      accountId: 'solarman:acct-demo-1',
      stationId: 'plant-1',
      deviceSn: 'SN-DEMO-0001',
      deviceType: 'INVERTER',
      status: 'ONLINE',
      isLive: true,
      batterySoc: 85,
    });
    expect(nodes[0].liveSolarPowerKw).toBeCloseTo(1.525);
    expect(nodes[0].consumptionPowerKw).toBeCloseTo(0.395);
  });
});
