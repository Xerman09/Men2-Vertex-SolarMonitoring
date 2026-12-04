/**
 * Append SolarTouch (Solarman) accounts to the fleet aggregate.
 *
 * Design rule: this never edits or re-derives the Deye portion of the summary. When the provider is
 * disabled — the default — the input object is returned untouched by identity, so the DeyeCloud fleet
 * behaves exactly as it did before this module existed. When enabled, SolarTouch accounts and their
 * nodes are *appended* and only the roll-up totals are recomputed.
 */
import type {
  AccountSummary,
  AggregatedFleetSummary,
  FleetMatrixNode,
  PlantInfo,
} from './types';
import type { SolarmanDevice, SolarmanFlow, SolarmanPlant } from './solarman-client';
import { SolarmanClient } from './solarman-client';
import {
  solarmanAccountsFromEnv,
  toAccountSummary,
  toFleetNodes,
  type SolarmanAccountConfig,
  type SolarmanPlantSnapshot,
} from './solarman-account';

/** The slice of SolarmanClient this module needs; injectable so tests never touch the network. */
export interface SolarmanReader {
  login(username: string, password: string): Promise<string>;
  listPlants(username: string): Promise<SolarmanPlant[]>;
  listDevices(username: string, plantId: string): Promise<SolarmanDevice[]>;
  getFlow(username: string, goodsId: string): Promise<SolarmanFlow>;
}

export interface SolarmanEnvLike {
  SOLARMAN_ENABLED?: string;
  SOLARMAN_USERNAMES?: string;
  SOLARMAN_USERNAME?: string;
  SOLARMAN_PASSWORD?: string;
}

export interface AppendSolarmanOptions {
  env?: SolarmanEnvLike;
  reader?: SolarmanReader;
  /** Restrict to these account identifiers, mirroring the Deye aggregator's accountIds filter. */
  accountIds?: string[];
  now?: Date;
  log?: (message: string, detail?: unknown) => void;
}

export function isSolarmanEnabled(env: SolarmanEnvLike = process.env as SolarmanEnvLike): boolean {
  const raw = (env.SOLARMAN_ENABLED ?? '').trim().toLowerCase();
  if (raw !== 'true' && raw !== '1' && raw !== 'yes') return false;
  // A provider with no accounts configured would only add noise.
  const usernames = (env.SOLARMAN_USERNAMES ?? env.SOLARMAN_USERNAME ?? '').trim();
  return usernames.length > 0;
}

function matchesAccountFilter(account: SolarmanAccountConfig, accountIds?: string[]): boolean {
  if (!accountIds || accountIds.length === 0) return true;
  const allowed = new Set(accountIds.map((id) => String(id).trim().toLowerCase()));
  return (
    allowed.has(account.id.toLowerCase()) ||
    allowed.has(account.username.toLowerCase()) ||
    allowed.has(`solarman:${account.username}`.toLowerCase())
  );
}

/** Read one account's plants, devices and latest flow. Failures are reported, never thrown. */
export async function collectSolarmanSnapshots(
  account: SolarmanAccountConfig,
  reader: SolarmanReader,
  password: string,
): Promise<SolarmanPlantSnapshot[]> {
  await reader.login(account.username, password);
  const plants = await reader.listPlants(account.username);
  // Plants and their flow reads run concurrently: 13 accounts would otherwise serialise into tens of
  // seconds on the fleet page.
  return Promise.all(
    plants.map(async (plant) => {
      const devices = await reader.listDevices(account.username, plant.id);
      const readings = await Promise.all(
        devices.map(async (device) => {
          if (!device.sn) return null;
          try {
            return [device.sn, await reader.getFlow(account.username, device.sn)] as const;
          } catch {
            // A missing flow only costs live readability; the device row still renders.
            return null;
          }
        }),
      );
      const flows: Record<string, SolarmanFlow> = {};
      for (const reading of readings) {
        if (reading) flows[reading[0]] = reading[1];
      }
      return { plant, devices, flows };
    }),
  );
}

function mergeTotals(
  base: AggregatedFleetSummary,
  accounts: AccountSummary[],
  nodes: FleetMatrixNode[],
  now: Date,
): AggregatedFleetSummary {
  const liveAccounts = accounts.filter((account) => account.isLive);
  const solarKw = accounts.reduce((sum, account) => sum + account.liveSolarPowerKw, 0);
  const dailyKwh = accounts.reduce((sum, account) => sum + account.dailyYieldKwh, 0);
  const capacityKw = accounts.reduce((sum, account) => sum + account.capacityKw, 0);
  const batteryPowerKw = accounts.reduce((sum, account) => sum + (account.batteryPowerKw ?? 0), 0);
  const gridPowerKw = accounts.reduce((sum, account) => sum + (account.gridPowerKw ?? 0), 0);
  const loadPowerKw = accounts.reduce((sum, account) => sum + (account.consumptionPowerKw ?? 0), 0);
  // SOC is averaged over the per-device nodes we can actually see (Deye nodes carry batterySoc too),
  // never over account counts, so the Deye average cannot be skewed by SolarTouch.
  const socs = [...base.nodes, ...nodes]
    .map((node) => node.batterySoc)
    .filter((value): value is number => typeof value === 'number' && value > 0);
  const avgBatterySoc = socs.length > 0 ? socs.reduce((a, b) => a + b, 0) / socs.length : 0;

  return {
    ...base,
    totalAccounts: base.totalAccounts + accounts.length,
    activeAccounts: base.activeAccounts + liveAccounts.length,
    totalPlants: base.totalPlants + accounts.reduce((sum, account) => sum + account.stationCount, 0),
    totalInverters: base.totalInverters + accounts.reduce((sum, account) => sum + account.deviceCount, 0),
    totalCapacityKw: base.totalCapacityKw + capacityKw,
    totalSolarPowerKw: base.totalSolarPowerKw + solarKw,
    totalDailyYieldKwh: base.totalDailyYieldKwh + dailyKwh,
    avgBatterySoc: Math.round(avgBatterySoc * 10) / 10,
    totalBatteryPowerKw: base.totalBatteryPowerKw + batteryPowerKw,
    netGridPowerKw: base.netGridPowerKw + gridPowerKw,
    totalLoadPowerKw: base.totalLoadPowerKw + loadPowerKw,
    accounts: [...base.accounts, ...accounts],
    nodes: [...base.nodes, ...nodes],
    isLive: base.isLive || liveAccounts.length > 0,
    lastUpdated: now.toISOString(),
  };
}

/**
 * Merge SolarTouch accounts into the fleet summary.
 * Returns the summary unchanged (same object) when the provider is disabled or unconfigured.
 * Any per-account failure degrades that account to OFFLINE rather than failing the whole fleet.
 */
export async function appendSolarmanFleet(
  summary: AggregatedFleetSummary,
  options: AppendSolarmanOptions = {},
): Promise<AggregatedFleetSummary> {
  const env = options.env ?? (process.env as SolarmanEnvLike);
  if (!isSolarmanEnabled(env)) return summary;

  const snapshot = await getSolarmanSnapshot(options);
  if (snapshot.accounts.length === 0) return summary;

  return mergeTotals(summary, snapshot.accounts, snapshot.nodes, options.now ?? new Date());
}

export interface SolarmanSnapshot {
  accounts: AccountSummary[];
  nodes: FleetMatrixNode[];
  fetchedAt: number;
}

/** Every surface (fleet, accounts, plants, stations) reads this, so the vendor is polled once. */
const SNAPSHOT_TTL_MS = 45_000;
const SNAPSHOT_CACHE = new Map<string, SolarmanSnapshot>();

export function clearSolarmanSnapshotCache(): void {
  SNAPSHOT_CACHE.clear();
}

/**
 * Plants in the shape the `/api/deye/plants` route returns, flattened across SolarTouch accounts.
 * Tagged with provider so the UI can tell them from Deye plants.
 */
export async function getSolarmanPlants(
  options: AppendSolarmanOptions = {},
): Promise<Array<PlantInfo & { accountId: string; accountName: string; provider: 'solarman' }>> {
  const snapshot = await getSolarmanSnapshot(options);
  return snapshot.accounts.flatMap((account) =>
    account.plants.map((plant) => ({
      ...plant,
      accountId: account.id,
      accountName: account.name,
      provider: 'solarman' as const,
    })),
  );
}

/**
 * Stations in the shape the `/api/deye/stations` route returns. Deye station records are loosely
 * typed (`Record<string, unknown>`), so the usual aliases are provided for both key conventions.
 */
export async function getSolarmanStations(
  options: AppendSolarmanOptions = {},
): Promise<Array<Record<string, unknown>>> {
  const snapshot = await getSolarmanSnapshot(options);
  return snapshot.accounts.flatMap((account) =>
    account.plants.map((plant) => ({
      accountId: account.id,
      accountName: account.name,
      provider: 'solarman',
      stationId: plant.stationId,
      id: plant.stationId,
      stationName: plant.stationName,
      name: plant.stationName,
      installedCapacityKw: plant.installedCapacityKw,
      capacityKw: plant.installedCapacityKw,
      liveSolarPowerKw: plant.liveSolarPowerKw ?? 0,
      dailyYieldKwh: plant.dailyYieldKwh ?? 0,
      batterySoc: plant.batterySoc ?? 0,
      deviceCount: plant.devices.length,
      isLive: true,
    })),
  );
}

function cacheKey(accounts: SolarmanAccountConfig[]): string {
  return accounts
    .map((account) => account.username)
    .sort()
    .join(',');
}

/**
 * Cached SolarTouch snapshot. Returns empty when the provider is disabled or has no accounts.
 * A cache hit costs no network calls, which is what keeps 13 accounts off every fleet render.
 */
export async function getSolarmanSnapshot(
  options: AppendSolarmanOptions = {},
): Promise<SolarmanSnapshot> {
  const empty: SolarmanSnapshot = { accounts: [], nodes: [], fetchedAt: 0 };
  const env = options.env ?? (process.env as SolarmanEnvLike);
  if (!isSolarmanEnabled(env)) return empty;

  const { reader, password } = resolveReader(options, env);
  if (!reader || !password) return empty;

  const accounts = solarmanAccountsFromEnv(env).filter((account) =>
    matchesAccountFilter(account, options.accountIds),
  );
  if (accounts.length === 0) return empty;

  const useCache = !options.reader; // an injected reader means tests: never cache
  const key = cacheKey(accounts);
  if (useCache) {
    const hit = SNAPSHOT_CACHE.get(key);
    if (hit && Date.now() - hit.fetchedAt < SNAPSHOT_TTL_MS) return hit;
  }

  const now = options.now ?? new Date();
  const summaries: AccountSummary[] = [];
  const nodes: FleetMatrixNode[] = [];

  // Accounts are independent, so they fan out; each one keeps its own failure boundary.
  const perAccount = await Promise.all(
    accounts.map(async (account) => {
      try {
        const snapshots = await collectSolarmanSnapshots(account, reader, password);
        return { summary: toAccountSummary(account, snapshots, now), nodes: toFleetNodes(account, snapshots) };
      } catch (error) {
        options.log?.('solarman.fleet.account_failed', { account: account.id, error: String(error) });
        const plants: PlantInfo[] = [];
        const summary: AccountSummary = {
          id: account.id,
          name: account.name,
          enabled: account.enabled,
          provider: 'solarman',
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
          plants,
          lastSyncedAt: now.toISOString(),
          source: 'cache',
        };
        return { summary, nodes: [] as FleetMatrixNode[] };
      }
    }),
  );

  for (const entry of perAccount) {
    summaries.push(entry.summary);
    nodes.push(...entry.nodes);
  }

  const snapshot: SolarmanSnapshot = { accounts: summaries, nodes, fetchedAt: now.getTime() };
  if (useCache) SNAPSHOT_CACHE.set(key, snapshot);
  return snapshot;
}

function resolveReader(
  options: AppendSolarmanOptions,
  env: SolarmanEnvLike,
): { reader: SolarmanReader | null; password: string | null } {
  const password = (env.SOLARMAN_PASSWORD ?? '').trim();
  if (options.reader) return { reader: options.reader, password: password || 'unused' };
  if (!password) return { reader: null, password: null };
  // Constructed only when the provider is actually enabled and configured.
  return { reader: new SolarmanClient(), password };
}
