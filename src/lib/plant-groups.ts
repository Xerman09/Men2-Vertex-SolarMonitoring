import type { AccountSummary } from './types';

/**
 * Shared plant-group domain model used by the persistence layer, API routes,
 * the Accounts management modal, and the TV slideshow scope filter.
 */

export const PLANT_GROUP_NAME_MAX_LENGTH = 60;
export const PLANT_GROUP_MAX_MEMBERSHIPS = 500;
export const PLANT_GROUP_MAX_COUNT = 100;

export const PLANT_GROUP_ID_REGEX = /^pg_[0-9a-f-]{36}$/;
export const PLANT_GROUP_MEMBER_ID_REGEX = /^[A-Za-z0-9_.@-]{1,160}$/;

export interface PlantGroupMembership {
  accountId: string;
  stationId: string;
}

export interface PlantGroup {
  id: string;
  name: string;
  plants: PlantGroupMembership[];
  createdAt: string;
  updatedAt: string;
}

export interface PlantGroupStoreFile {
  version: 1;
  groups: PlantGroup[];
  /** Group ids the TV slideshow should use when no kiosk override exists. */
  defaultGroupIds: string[];
}

/**
 * Stable composite membership key. Account and station ids are validated
 * against PLANT_GROUP_MEMBER_ID_REGEX, so the "::" separator is unambiguous.
 */
export function plantGroupKey(accountId: string, stationId: string): string {
  return `${String(accountId).trim()}::${String(stationId).trim()}`;
}

export function normalizePlantGroupName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length > PLANT_GROUP_NAME_MAX_LENGTH) return null;
  return cleaned;
}

export function normalizePlantGroupMembership(raw: unknown): PlantGroupMembership | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const accountId = typeof candidate.accountId === 'string' ? candidate.accountId.trim() : '';
  const stationId = typeof candidate.stationId === 'string' ? candidate.stationId.trim() : '';
  if (!PLANT_GROUP_MEMBER_ID_REGEX.test(accountId)) return null;
  if (!PLANT_GROUP_MEMBER_ID_REGEX.test(stationId)) return null;
  return { accountId, stationId };
}

/**
 * Validates, de-duplicates, and deterministically orders plant memberships.
 */
export function normalizePlantGroupMemberships(raw: unknown): PlantGroupMembership[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const memberships: PlantGroupMembership[] = [];
  for (const item of raw) {
    const membership = normalizePlantGroupMembership(item);
    if (!membership) continue;
    const key = plantGroupKey(membership.accountId, membership.stationId);
    if (seen.has(key)) continue;
    seen.add(key);
    memberships.push(membership);
    if (memberships.length >= PLANT_GROUP_MAX_MEMBERSHIPS) break;
  }
  return memberships.sort((a, b) =>
    plantGroupKey(a.accountId, a.stationId).localeCompare(plantGroupKey(b.accountId, b.stationId))
  );
}

function parseTimestamp(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) return fallback;
  return Number.isNaN(Date.parse(raw)) ? fallback : raw;
}

export function parsePlantGroup(raw: unknown): PlantGroup | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
  if (!PLANT_GROUP_ID_REGEX.test(id)) return null;
  const name = normalizePlantGroupName(candidate.name);
  if (!name) return null;
  const fallbackTimestamp = new Date(0).toISOString();
  const createdAt = parseTimestamp(candidate.createdAt, fallbackTimestamp);
  const updatedAt = parseTimestamp(candidate.updatedAt, createdAt);
  return {
    id,
    name,
    plants: normalizePlantGroupMemberships(candidate.plants),
    createdAt,
    updatedAt,
  };
}

/**
 * Tolerant reader for the on-disk store file: invalid rows are dropped rather
 * than poisoning the whole list.
 */
export function parsePlantGroupStore(raw: unknown): PlantGroup[] {
  if (!raw || typeof raw !== 'object') return [];
  const candidate = raw as Record<string, unknown>;
  const rows = Array.isArray(candidate.groups) ? candidate.groups : [];
  const seenIds = new Set<string>();
  const groups: PlantGroup[] = [];
  for (const row of rows) {
    const group = parsePlantGroup(row);
    if (!group || seenIds.has(group.id)) continue;
    seenIds.add(group.id);
    groups.push(group);
    if (groups.length >= PLANT_GROUP_MAX_COUNT) break;
  }
  return groups;
}

export function serializePlantGroupStore(
  groups: PlantGroup[],
  defaultGroupIds: string[] = []
): PlantGroupStoreFile {
  const validIds = new Set(groups.map((group) => group.id));
  return {
    version: 1,
    groups,
    defaultGroupIds: Array.from(new Set(defaultGroupIds.filter((id) => validIds.has(id)))),
  };
}

/** Parses the TV-default selection, dropping deleted/unknown group ids. */
export function parsePlantGroupDefaults(raw: unknown, groups: PlantGroup[]): string[] {
  if (!raw || typeof raw !== 'object') return [];
  const candidate = raw as Record<string, unknown>;
  if (!Array.isArray(candidate.defaultGroupIds)) return [];
  const validIds = new Set(groups.map((group) => group.id));
  const defaults: string[] = [];
  for (const value of candidate.defaultGroupIds) {
    if (typeof value !== 'string') continue;
    const id = value.trim();
    if (validIds.has(id) && !defaults.includes(id)) defaults.push(id);
  }
  return defaults;
}

/**
 * Resolves the union of plant keys represented by the selected group ids.
 * Returns null when no groups are selected (meaning "all plants").
 */
export function resolveSelectedPlantGroupKeys(
  groups: PlantGroup[],
  selectedGroupIds: string[]
): Set<string> | null {
  if (!Array.isArray(selectedGroupIds) || selectedGroupIds.length === 0) return null;
  const selected = new Set(selectedGroupIds);
  const keys = new Set<string>();
  for (const group of groups) {
    if (!selected.has(group.id)) continue;
    for (const plant of group.plants) {
      keys.add(plantGroupKey(plant.accountId, plant.stationId));
    }
  }
  return keys;
}

/**
 * Returns copies of the authorized accounts whose plants are restricted to the
 * supplied membership keys. Accounts left without plants are removed so that
 * fleet/account rollup slides are computed from the filtered plant set only.
 */
export function filterAccountsByPlantGroupKeys(
  accounts: AccountSummary[],
  keys: Set<string> | null
): AccountSummary[] {
  if (!keys) return accounts;
  const filtered: AccountSummary[] = [];
  for (const account of accounts) {
    const plants = (account.plants || []).filter((plant) =>
      keys.has(plantGroupKey(account.id, String(plant.stationId)))
    );
    if (plants.length === 0) continue;
    filtered.push({ ...account, plants });
  }
  return filtered;
}

/**
 * Groups that actually reference at least one plant present in the supplied
 * authorized accounts. Used to keep consumer group pickers tenant-safe.
 */
export function filterPlantGroupsForAccounts(
  groups: PlantGroup[],
  accounts: AccountSummary[]
): PlantGroup[] {
  const available = new Set<string>();
  for (const account of accounts) {
    for (const plant of account.plants || []) {
      available.add(plantGroupKey(account.id, String(plant.stationId)));
    }
  }
  return groups
    .map((group) => ({
      ...group,
      plants: group.plants.filter((plant) =>
        available.has(plantGroupKey(plant.accountId, plant.stationId))
      ),
    }))
    .filter((group) => group.plants.length > 0);
}

export function prunePlantGroupSelection(
  selectedGroupIds: string[],
  availableGroupIds: string[]
): string[] {
  if (selectedGroupIds.length === 0) return [];
  const available = new Set(availableGroupIds);
  return selectedGroupIds.filter((id) => available.has(id));
}

export function parsePlantGroupIdsParam(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (!PLANT_GROUP_ID_REGEX.test(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= 20) break;
  }
  return ids;
}

export function serializePlantGroupIdsParam(ids: string[]): string {
  return ids.filter((id) => PLANT_GROUP_ID_REGEX.test(id)).join(',');
}

/**
 * Short HUD label for the current group selection.
 */
export function getPlantGroupSelectionLabel(
  groups: ReadonlyArray<Pick<PlantGroup, 'id' | 'name'>>,
  selectedGroupIds: string[]
): string {
  if (selectedGroupIds.length === 0) return 'All Plants';
  if (selectedGroupIds.length === 1) {
    const match = groups.find((group) => group.id === selectedGroupIds[0]);
    return match?.name || '1 Group';
  }
  return `${selectedGroupIds.length} Groups`;
}
