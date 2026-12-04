/**
 * Solarman / SolarTouch accounts as DSM sees them.
 *
 * DSM's existing account model (`DeyeAccountConfig`) assumes the official DeyeCloud OpenAPI: appId,
 * appSecret, email and password per account. A SolarTouch account has none of those — it is a single
 * username with one shared fleet password held in the environment. Rather than widen that model,
 * Solarman accounts live in their own type and are adapted into the shared DSM shapes here.
 *
 * Nothing in this module touches the Deye code path: it is additive, so the existing fleet keeps
 * working unchanged while the Solarman provider is wired in.
 */
import type {
  AccountSummary,
  DeviceInfo,
  FleetMatrixNode,
  InverterConfig,
  PlantInfo,
} from './types';
import type {
  SolarmanDevice,
  SolarmanFlow,
  SolarmanPlant,
  SolarmanPlantTotals,
} from './solarman-client';

export type AccountProvider = 'deyecloud' | 'solarman';

export interface SolarmanAccountConfig {
  /** `solarman:<username>` so ids never collide with Deye account ids. */
  id: string;
  name: string;
  enabled: boolean;
  provider: 'solarman';
  username: string;
  admin?: boolean;
  isDemo?: boolean;
  lastSyncedAt?: string;
  plants?: PlantInfo[];
}

export interface SolarmanPlantSnapshot {
  plant: SolarmanPlant;
  devices: SolarmanDevice[];
  /** Latest flow-graph reading per device, keyed by device serial. */
  flows?: Record<string, SolarmanFlow>;
  totals?: SolarmanPlantTotals | null;
}

export interface SolarmanEnvLike {
  SOLARMAN_USERNAMES?: string;
  SOLARMAN_USERNAME?: string;
}

/**
 * Build account configs from the environment. The password is deliberately not copied into the
 * config: callers read `SOLARMAN_PASSWORD` at request time so it never lands in caches or logs.
 */
export function solarmanAccountsFromEnv(env: SolarmanEnvLike): SolarmanAccountConfig[] {
  const raw = env.SOLARMAN_USERNAMES ?? env.SOLARMAN_USERNAME ?? '';
  const seen = new Set<string>();
  const accounts: SolarmanAccountConfig[] = [];
  for (const candidate of raw.split(',')) {
    const username = candidate.trim();
    if (!username) continue;
    const key = username.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    accounts.push({
      id: `solarman:${username}`,
      name: username,
      enabled: true,
      provider: 'solarman',
      username,
    });
  }
  return accounts;
}

/** `SE 6KHB-D1/LV-ECO` -> 6, `SUN-120K-SG01HP3` -> 120. Returns 0 when the model states no rating. */
export function parseRatedKw(model: string): number {
  if (!model) return 0;
  const match = model.match(/(\d+(?:\.\d+)?)\s*K/i);
  if (!match) return 0;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : 0;
}

/** Solarman device status codes -> DSM device status. 1 normal, 2 standby, 3 fault, 4 offline. */
export function toDeviceStatus(status: number): 'ONLINE' | 'STANDBY' | 'FAULT' | 'OFFLINE' {
  switch (status) {
    case 1:
      return 'ONLINE';
    case 2:
      return 'STANDBY';
    case 3:
      return 'FAULT';
    default:
      return 'OFFLINE';
  }
}

function toAccountStatus(devices: SolarmanDevice[]): AccountSummary['status'] {
  if (devices.length === 0) return 'OFFLINE';
  const statuses = devices.map((device) => toDeviceStatus(device.status));
  if (statuses.includes('FAULT')) return 'ALARM';
  if (statuses.some((status) => status === 'ONLINE' || status === 'STANDBY')) return 'ONLINE';
  return 'OFFLINE';
}

/** kW from a device, preferring the live flow reading and falling back to the last known value. */
function deviceSolarKw(device: SolarmanDevice, flow?: SolarmanFlow): number {
  if (flow?.pvPowerW != null) return flow.pvPowerW / 1000;
  if (device.outputPowerW != null) return device.outputPowerW / 1000;
  return 0;
}

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

export function toDeviceInfo(device: SolarmanDevice): DeviceInfo {
  return {
    deviceSn: device.sn,
    deviceType: 'INVERTER',
    name: device.name || device.sn,
    model: device.model || undefined,
    ratedKw: parseRatedKw(device.model) || undefined,
    status: toDeviceStatus(device.status),
  };
}

export function toInverterConfig(device: SolarmanDevice): InverterConfig {
  return {
    sn: device.sn,
    name: device.name || device.sn,
    model: device.model,
    ratedKw: parseRatedKw(device.model),
  };
}

export function toPlantInfo(snapshot: SolarmanPlantSnapshot): PlantInfo {
  const flows = snapshot.flows ?? {};
  const liveSolarKw = snapshot.devices.reduce(
    (sum, device) => sum + deviceSolarKw(device, flows[device.sn]),
    0,
  );
  const dailyKwh = snapshot.totals?.pvTodayKwh ?? snapshot.devices.reduce(
    (sum, device) => sum + (device.todayKwh ?? 0),
    0,
  );
  const socValues = snapshot.devices
    .map((device) => flows[device.sn]?.batterySocPct)
    .filter((value): value is number => typeof value === 'number');

  return {
    stationId: snapshot.plant.id,
    stationName: snapshot.plant.name,
    installedCapacityKw: snapshot.devices.reduce((sum, device) => sum + parseRatedKw(device.model), 0),
    liveSolarPowerKw: round(liveSolarKw),
    dailyYieldKwh: round(dailyKwh),
    batterySoc: socValues.length
      ? round(socValues.reduce((sum, value) => sum + value, 0) / socValues.length, 1)
      : undefined,
    devices: snapshot.devices.map(toDeviceInfo),
  };
}

export function toAccountSummary(
  account: SolarmanAccountConfig,
  snapshots: SolarmanPlantSnapshot[],
  now: Date = new Date(),
): AccountSummary {
  const allDevices = snapshots.flatMap((snapshot) => snapshot.devices);
  const allFlows = snapshots.flatMap((snapshot) => Object.values(snapshot.flows ?? {}));

  const liveSolarKw = snapshots.reduce(
    (sum, snapshot) =>
      sum +
      snapshot.devices.reduce(
        (deviceSum, device) => deviceSum + deviceSolarKw(device, (snapshot.flows ?? {})[device.sn]),
        0,
      ),
    0,
  );
  const dailyKwh = snapshots.reduce(
    (sum, snapshot) =>
      sum +
      (snapshot.totals?.pvTodayKwh ??
        snapshot.devices.reduce((deviceSum, device) => deviceSum + (device.todayKwh ?? 0), 0)),
    0,
  );
  const batteryPowers = allFlows
    .map((flow) => flow.batteryPowerW)
    .filter((value): value is number => typeof value === 'number');
  const gridPowers = allFlows
    .map((flow) => flow.gridPowerW)
    .filter((value): value is number => typeof value === 'number');
  const loadPowers = allFlows
    .map((flow) => flow.loadPowerW)
    .filter((value): value is number => typeof value === 'number');
  const socValues = allFlows
    .map((flow) => flow.batterySocPct)
    .filter((value): value is number => typeof value === 'number');

  const capacityKw = allDevices.reduce((sum, device) => sum + parseRatedKw(device.model), 0);

  return {
    id: account.id,
    name: account.name,
    provider: 'solarman',
    enabled: account.enabled,
    admin: account.admin,
    isDemo: account.isDemo,
    isLive: allDevices.some((device) => toDeviceStatus(device.status) === 'ONLINE'),
    stationCount: snapshots.length,
    deviceCount: allDevices.length,
    inverterCount: allDevices.length,
    loggerCount: 0,
    liveSolarPowerKw: round(liveSolarKw),
    dailyYieldKwh: round(dailyKwh),
    gridPowerKw: gridPowers.length ? round(gridPowers.reduce((a, b) => a + b, 0) / 1000) : undefined,
    consumptionPowerKw: loadPowers.length
      ? round(loadPowers.reduce((a, b) => a + b, 0) / 1000)
      : undefined,
    // Deye reports charging as negative watts; DSM's convention is positive = charging.
    batteryPowerKw: batteryPowers.length
      ? round(-batteryPowers.reduce((a, b) => a + b, 0) / 1000)
      : undefined,
    batterySoc: socValues.length
      ? round(socValues.reduce((a, b) => a + b, 0) / socValues.length, 1)
      : undefined,
    capacityKw: round(capacityKw),
    status: toAccountStatus(allDevices),
    lastPingMs: 0,
    plants: snapshots.map(toPlantInfo),
    inverters: allDevices.map(toInverterConfig),
    autoDiscovered: false,
    lastSyncedAt: account.lastSyncedAt ?? now.toISOString(),
    source: 'cache',
  };
}

export function toFleetNodes(
  account: SolarmanAccountConfig,
  snapshots: SolarmanPlantSnapshot[],
): FleetMatrixNode[] {
  const nodes: FleetMatrixNode[] = [];
  for (const snapshot of snapshots) {
    const flows = snapshot.flows ?? {};
    for (const device of snapshot.devices) {
      const flow = flows[device.sn];
      const status = toDeviceStatus(device.status);
      nodes.push({
        accountId: account.id,
        accountName: account.name,
        provider: 'solarman',
        stationName: snapshot.plant.name,
        stationId: snapshot.plant.id,
        deviceSn: device.sn,
        deviceType: 'INVERTER',
        model: device.model,
        ratedKw: parseRatedKw(device.model) || undefined,
        liveSolarPowerKw: round(deviceSolarKw(device, flow)),
        dailyYieldKwh: device.todayKwh ?? undefined,
        gridPowerKw: flow?.gridPowerW != null ? round(flow.gridPowerW / 1000) : undefined,
        consumptionPowerKw: flow?.loadPowerW != null ? round(flow.loadPowerW / 1000) : undefined,
        batterySoc: flow?.batterySocPct ?? 0,
        mode: flow ? String(flow.workMode ?? '') : '',
        status,
        isLive: status === 'ONLINE',
      });
    }
  }
  return nodes;
}
