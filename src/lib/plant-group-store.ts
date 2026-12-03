import { randomUUID } from 'crypto';
import { createLogger } from './logger';
import {
  PLANT_GROUP_MAX_COUNT,
  PLANT_GROUP_MAX_MEMBERSHIPS,
  PLANT_GROUP_NAME_MAX_LENGTH,
  normalizePlantGroupMemberships,
  normalizePlantGroupName,
  type PlantGroup,
  type PlantGroupMembership,
} from './plant-groups';

const log = createLogger('PlantGroupStore');

const GROUPS_COLLECTION = 'iot_solar_plant_groups';
const MEMBERS_COLLECTION = 'iot_solar_plant_group_members';
const DEFAULTS_COLLECTION = 'iot_solar_plant_group_defaults';
const REQUEST_TIMEOUT_MS = 15_000;

export type PlantGroupMutationResult =
  { ok: true; group: PlantGroup } | { ok: false; status: 400 | 404 | 409 | 500; error: string };

export type PlantGroupDeleteResult =
  { ok: true; id: string } | { ok: false; status: 404 | 500; error: string };

export type PlantGroupDefaultsResult =
  | { ok: true; defaultGroupIds: string[] }
  | { ok: false; status: 400 | 500; error: string };

interface DirectusGroupRow {
  id: string;
  name: string;
  created_at: string | null;
  updated_at: string | null;
}

interface DirectusMemberRow {
  id: number;
  group_id: string;
  account_id: string;
  station_id: string;
}

interface DirectusDefaultRow {
  id: number;
  group_id: string;
}

interface DirectusListResponse<T> {
  data: T[];
}

class DirectusRequestError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'DirectusRequestError';
    this.status = status;
  }
}

function directusEndpoint(path: string): string {
  const base = (process.env.DIRECTUS_BASE_URL || process.env.DIRECTUS_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (!base) throw new Error('DIRECTUS_BASE_URL is not configured');
  return `${base}${path}`;
}

function directusToken(): string {
  const token = (
    process.env.DIRECTUS_API_TOKEN ||
    process.env.DIRECTUS_TOKEN ||
    ''
  ).trim();
  if (!token) throw new Error('DIRECTUS_API_TOKEN is not configured');
  return token;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(directusEndpoint(path), {
    ...init,
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${directusToken()}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });

  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'errors' in body
        ? JSON.stringify((body as { errors?: unknown }).errors)
        : `Directus request failed with ${response.status}`;
    throw new DirectusRequestError(response.status, message);
  }

  return body as T;
}

function isUniqueConstraint(error: unknown): boolean {
  return (
    error instanceof DirectusRequestError &&
    (error.status === 409 ||
      /unique|duplicate|ER_DUP_ENTRY/i.test(error.message))
  );
}

function buildGroupId(): string {
  return `pg_${randomUUID()}`;
}

function groupFromRows(
  groups: DirectusGroupRow[],
  members: DirectusMemberRow[]
): PlantGroup[] {
  const membersByGroup = new Map<string, PlantGroupMembership[]>();
  for (const member of members) {
    const list = membersByGroup.get(member.group_id) ?? [];
    list.push({ accountId: member.account_id, stationId: member.station_id });
    membersByGroup.set(member.group_id, list);
  }

  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    plants: membersByGroup.get(group.id) ?? [],
    createdAt: group.created_at || '',
    updatedAt: group.updated_at || '',
  }));
}

async function fetchGroupsAndMembers(): Promise<PlantGroup[]> {
  const [groupsResponse, membersResponse] = await Promise.all([
    request<DirectusListResponse<DirectusGroupRow>>(
      `/items/${GROUPS_COLLECTION}?limit=-1&sort=created_at&fields=id,name,created_at,updated_at`
    ),
    request<DirectusListResponse<DirectusMemberRow>>(
      `/items/${MEMBERS_COLLECTION}?limit=-1&sort=id&fields=id,group_id,account_id,station_id`
    ),
  ]);
  return groupFromRows(groupsResponse.data || [], membersResponse.data || []);
}

async function fetchMemberships(groupId: string): Promise<DirectusMemberRow[]> {
  const encodedId = encodeURIComponent(groupId);
  const response = await request<DirectusListResponse<DirectusMemberRow>>(
    `/items/${MEMBERS_COLLECTION}?limit=-1&filter[group_id][_eq]=${encodedId}&fields=id,group_id,account_id,station_id`
  );
  return response.data || [];
}

async function deleteItem(collection: string, id: string | number): Promise<void> {
  await request(`/items/${collection}/${encodeURIComponent(String(id))}`, {
    method: 'DELETE',
  });
}

async function insertMembers(
  groupId: string,
  memberships: PlantGroupMembership[]
): Promise<void> {
  if (memberships.length === 0) return;
  await request(`/items/${MEMBERS_COLLECTION}`, {
    method: 'POST',
    body: JSON.stringify(
      memberships.map((membership) => ({
        group_id: groupId,
        account_id: membership.accountId,
        station_id: membership.stationId,
      }))
    ),
  });
}

export async function readPlantGroups(): Promise<PlantGroup[]> {
  return fetchGroupsAndMembers();
}

export async function readPlantGroupDefaults(): Promise<string[]> {
  const response = await request<DirectusListResponse<DirectusDefaultRow>>(
    `/items/${DEFAULTS_COLLECTION}?limit=-1&sort=id&fields=id,group_id`
  );
  return (response.data || []).map((row) => row.group_id);
}

export interface CreatePlantGroupInput {
  name: unknown;
  plants?: unknown;
}

export async function createPlantGroup(
  input: CreatePlantGroupInput
): Promise<PlantGroupMutationResult> {
  const name = normalizePlantGroupName(input.name);
  if (!name) {
    return {
      ok: false,
      status: 400,
      error: `Group name is required and must be at most ${PLANT_GROUP_NAME_MAX_LENGTH} characters`,
    };
  }

  const plants = normalizePlantGroupMemberships(input.plants ?? []);
  if (plants.length > PLANT_GROUP_MAX_MEMBERSHIPS) {
    return {
      ok: false,
      status: 400,
      error: `A group can contain at most ${PLANT_GROUP_MAX_MEMBERSHIPS} plants`,
    };
  }

  try {
    const groups = await readPlantGroups();
    if (groups.length >= PLANT_GROUP_MAX_COUNT) {
      return {
        ok: false,
        status: 409,
        error: `Maximum of ${PLANT_GROUP_MAX_COUNT} plant groups reached`,
      };
    }
    if (groups.some((group) => group.name.toLowerCase() === name.toLowerCase())) {
      return {
        ok: false,
        status: 409,
        error: `A plant group named "${name}" already exists`,
      };
    }

    const timestamp = new Date().toISOString();
    const group: PlantGroup = {
      id: buildGroupId(),
      name,
      plants,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    await request(`/items/${GROUPS_COLLECTION}`, {
      method: 'POST',
      body: JSON.stringify({
        id: group.id,
        name: group.name,
        created_at: group.createdAt,
        updated_at: group.updatedAt,
      }),
    });

    try {
      await insertMembers(group.id, group.plants);
    } catch (error) {
      try {
        await deleteItem(GROUPS_COLLECTION, group.id);
      } catch (cleanupError) {
        log.error('Failed cleaning up plant group after member failure', cleanupError);
      }
      throw error;
    }

    return { ok: true, group };
  } catch (error) {
    if (isUniqueConstraint(error)) {
      return { ok: false, status: 409, error: `A plant group named "${name}" already exists` };
    }
    log.error('Failed creating plant group', error);
    return { ok: false, status: 500, error: 'Failed to persist plant group' };
  }
}

export interface UpdatePlantGroupInput {
  name?: unknown;
  plants?: unknown;
}

export async function updatePlantGroup(
  id: string,
  updates: UpdatePlantGroupInput
): Promise<PlantGroupMutationResult> {
  let existing: PlantGroup | undefined;
  try {
    const groups = await readPlantGroups();
    existing = groups.find((group) => group.id === id);
  } catch (error) {
    log.error('Failed reading plant groups before update', error);
    return { ok: false, status: 500, error: 'Failed to load plant group' };
  }
  if (!existing) {
    return { ok: false, status: 404, error: 'Plant group not found' };
  }

  const nextName =
    updates.name === undefined ? existing.name : normalizePlantGroupName(updates.name);
  if (!nextName) {
    return {
      ok: false,
      status: 400,
      error: `Group name is required and must be at most ${PLANT_GROUP_NAME_MAX_LENGTH} characters`,
    };
  }

  let nextPlants = existing.plants;
  if (updates.plants !== undefined) {
    if (
      !Array.isArray(updates.plants) ||
      updates.plants.length > PLANT_GROUP_MAX_MEMBERSHIPS
    ) {
      return {
        ok: false,
        status: 400,
        error: `Plants must be an array of at most ${PLANT_GROUP_MAX_MEMBERSHIPS} entries`,
      };
    }
    nextPlants = normalizePlantGroupMemberships(updates.plants);
  }

  const timestamp = new Date().toISOString();
  const updated: PlantGroup = {
    ...existing,
    name: nextName,
    plants: nextPlants,
    updatedAt: timestamp,
  };

  try {
    const groups = await readPlantGroups();
    if (
      groups.some(
        (group) =>
          group.id !== id && group.name.toLowerCase() === nextName.toLowerCase()
      )
    ) {
      return {
        ok: false,
        status: 409,
        error: `A plant group named "${nextName}" already exists`,
      };
    }

    await request(`/items/${GROUPS_COLLECTION}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: updated.name, updated_at: updated.updatedAt }),
    });

    if (updates.plants !== undefined) {
      const currentMembers = await fetchMemberships(id);
      for (const member of currentMembers) {
        await deleteItem(MEMBERS_COLLECTION, member.id);
      }

      try {
        await insertMembers(id, updated.plants);
      } catch (error) {
        // Best-effort restore of the previous memberships.
        try {
          await insertMembers(id, existing.plants);
        } catch (restoreError) {
          log.error(
            'Failed restoring plant group members after update failure',
            restoreError
          );
        }
        throw error;
      }
    }

    return { ok: true, group: updated };
  } catch (error) {
    if (isUniqueConstraint(error)) {
      return { ok: false, status: 409, error: 'A plant group with that name already exists' };
    }
    log.error('Failed updating plant group', error);
    return { ok: false, status: 500, error: 'Failed to persist plant group changes' };
  }
}

export async function deletePlantGroup(id: string): Promise<PlantGroupDeleteResult> {
  try {
    const groups = await readPlantGroups();
    if (!groups.some((group) => group.id === id)) {
      return { ok: false, status: 404, error: 'Plant group not found' };
    }
    await deleteItem(GROUPS_COLLECTION, id);
    return { ok: true, id };
  } catch (error) {
    log.error('Failed deleting plant group', error);
    return { ok: false, status: 500, error: 'Failed to delete plant group' };
  }
}

export async function setPlantGroupDefaults(
  ids: string[]
): Promise<PlantGroupDefaultsResult> {
  try {
    const groups = await readPlantGroups();
    const validIds = new Set(groups.map((group) => group.id));
    const unknown = ids.filter((id) => !validIds.has(id));
    if (unknown.length > 0) {
      return { ok: false, status: 400, error: 'One or more plant groups do not exist' };
    }

    const defaultGroupIds = Array.from(new Set(ids));
    const existing = await request<DirectusListResponse<DirectusDefaultRow>>(
      `/items/${DEFAULTS_COLLECTION}?limit=-1&sort=id&fields=id,group_id`
    );

    for (const row of existing.data || []) {
      await deleteItem(DEFAULTS_COLLECTION, row.id);
    }

    try {
      if (defaultGroupIds.length > 0) {
        await request(`/items/${DEFAULTS_COLLECTION}`, {
          method: 'POST',
          body: JSON.stringify(defaultGroupIds.map((groupId) => ({ group_id: groupId }))),
        });
      }
    } catch (error) {
      // Best-effort restore of the previous default selection.
      try {
        const previous = (existing.data || []).map((row) => ({
          group_id: row.group_id,
        }));
        if (previous.length > 0) {
          await request(`/items/${DEFAULTS_COLLECTION}`, {
            method: 'POST',
            body: JSON.stringify(previous),
          });
        }
      } catch (restoreError) {
        log.error('Failed restoring TV default groups after failure', restoreError);
      }
      throw error;
    }

    return { ok: true, defaultGroupIds };
  } catch (error) {
    log.error('Failed saving TV default groups', error);
    return { ok: false, status: 500, error: 'Failed to persist TV default groups' };
  }
}
