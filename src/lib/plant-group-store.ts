import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { createLogger } from './logger';
import {
  PLANT_GROUP_MAX_COUNT,
  PLANT_GROUP_MAX_MEMBERSHIPS,
  PLANT_GROUP_NAME_MAX_LENGTH,
  normalizePlantGroupMemberships,
  normalizePlantGroupName,
  parsePlantGroupDefaults,
  parsePlantGroupStore,
  serializePlantGroupStore,
  type PlantGroup,
} from './plant-groups';

const log = createLogger('PlantGroupStore');

const STORE_FILENAME = 'plant-groups.json';

export type PlantGroupMutationResult =
  { ok: true; group: PlantGroup } | { ok: false; status: 400 | 404 | 409 | 500; error: string };

export type PlantGroupDeleteResult =
  { ok: true; id: string } | { ok: false; status: 404 | 500; error: string };

export function getPlantGroupStorePath(): string {
  const dataDir = process.env.DSM_PLANT_GROUPS_DIR || process.env.DSM_DATA_DIR || process.cwd();
  return path.resolve(dataDir, STORE_FILENAME);
}

function buildGroupId(): string {
  return `pg_${randomUUID()}`;
}

function normalizeNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function nameConflicts(groups: PlantGroup[], name: string, excludeId?: string): boolean {
  const target = normalizeNameKey(name);
  return groups.some((group) => group.id !== excludeId && normalizeNameKey(group.name) === target);
}

/**
 * Reads and validates the local plant-groups file. A missing file is a clean
 * empty state; malformed rows are dropped with a structured warning.
 */
export function readPlantGroups(): PlantGroup[] {
  const storePath = getPlantGroupStorePath();
  try {
    if (!fs.existsSync(storePath)) return [];
    const raw = fs.readFileSync(storePath, 'utf8');
    return parsePlantGroupStore(JSON.parse(raw));
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code !== 'ENOENT') {
      log.warn('Failed reading plant groups store', { storePath }, error);
    }
    return [];
  }
}

export function readPlantGroupDefaults(): string[] {
  const storePath = getPlantGroupStorePath();
  try {
    if (!fs.existsSync(storePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    return parsePlantGroupDefaults(parsed, parsePlantGroupStore(parsed));
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code !== 'ENOENT') {
      log.warn('Failed reading plant group defaults', { storePath }, error);
    }
    return [];
  }
}

function writePlantGroups(groups: PlantGroup[], defaultGroupIds: string[]): boolean {
  const storePath = getPlantGroupStorePath();
  const tempPath = `${storePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(
      tempPath,
      JSON.stringify(serializePlantGroupStore(groups, defaultGroupIds), null, 2),
      'utf8'
    );
    fs.renameSync(tempPath, storePath);
    return true;
  } catch (error) {
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch (cleanupError) {
        log.warn('Failed cleaning up temporary plant groups file', { tempPath }, cleanupError);
      }
    }
    log.error('Failed writing plant groups store', error, { storePath });
    return false;
  }
}

export interface CreatePlantGroupInput {
  name: unknown;
  plants?: unknown;
}

export function createPlantGroup(input: CreatePlantGroupInput): PlantGroupMutationResult {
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

  const groups = readPlantGroups();
  const defaultGroupIds = readPlantGroupDefaults();
  if (groups.length >= PLANT_GROUP_MAX_COUNT) {
    return {
      ok: false,
      status: 409,
      error: `Maximum of ${PLANT_GROUP_MAX_COUNT} plant groups reached`,
    };
  }
  if (nameConflicts(groups, name)) {
    return { ok: false, status: 409, error: `A plant group named "${name}" already exists` };
  }

  const timestamp = new Date().toISOString();
  const group: PlantGroup = {
    id: buildGroupId(),
    name,
    plants,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  if (!writePlantGroups([...groups, group], defaultGroupIds)) {
    return { ok: false, status: 500, error: 'Failed to persist plant group' };
  }
  return { ok: true, group };
}

export interface UpdatePlantGroupInput {
  name?: unknown;
  plants?: unknown;
}

export function updatePlantGroup(
  id: string,
  updates: UpdatePlantGroupInput
): PlantGroupMutationResult {
  const groups = readPlantGroups();
  const defaultGroupIds = readPlantGroupDefaults();
  const index = groups.findIndex((group) => group.id === id);
  if (index < 0) {
    return { ok: false, status: 404, error: 'Plant group not found' };
  }

  const current = groups[index];
  const nextName =
    updates.name === undefined ? current.name : normalizePlantGroupName(updates.name);
  if (!nextName) {
    return {
      ok: false,
      status: 400,
      error: `Group name is required and must be at most ${PLANT_GROUP_NAME_MAX_LENGTH} characters`,
    };
  }
  if (nameConflicts(groups, nextName, id)) {
    return { ok: false, status: 409, error: `A plant group named "${nextName}" already exists` };
  }

  let nextPlants = current.plants;
  if (updates.plants !== undefined) {
    if (!Array.isArray(updates.plants) || updates.plants.length > PLANT_GROUP_MAX_MEMBERSHIPS) {
      return {
        ok: false,
        status: 400,
        error: `Plants must be an array of at most ${PLANT_GROUP_MAX_MEMBERSHIPS} entries`,
      };
    }
    nextPlants = normalizePlantGroupMemberships(updates.plants);
  }

  const group: PlantGroup = {
    ...current,
    name: nextName,
    plants: nextPlants,
    updatedAt: new Date().toISOString(),
  };
  const nextGroups = groups.map((row, i) => (i === index ? group : row));

  if (!writePlantGroups(nextGroups, defaultGroupIds)) {
    return { ok: false, status: 500, error: 'Failed to persist plant group changes' };
  }
  return { ok: true, group };
}

export function deletePlantGroup(id: string): PlantGroupDeleteResult {
  const groups = readPlantGroups();
  if (!groups.some((group) => group.id === id)) {
    return { ok: false, status: 404, error: 'Plant group not found' };
  }
  const nextGroups = groups.filter((group) => group.id !== id);
  const nextDefaults = readPlantGroupDefaults().filter((groupId) => groupId !== id);
  if (!writePlantGroups(nextGroups, nextDefaults)) {
    return { ok: false, status: 500, error: 'Failed to delete plant group' };
  }
  return { ok: true, id };
}

export type PlantGroupDefaultsResult =
  | { ok: true; defaultGroupIds: string[] }
  | { ok: false; status: 400 | 500; error: string };

export function setPlantGroupDefaults(ids: string[]): PlantGroupDefaultsResult {
  const groups = readPlantGroups();
  const validIds = new Set(groups.map((group) => group.id));
  const unknown = ids.filter((id) => !validIds.has(id));
  if (unknown.length > 0) {
    return { ok: false, status: 400, error: 'One or more plant groups do not exist' };
  }
  const defaultGroupIds = Array.from(new Set(ids));
  if (!writePlantGroups(groups, defaultGroupIds)) {
    return { ok: false, status: 500, error: 'Failed to persist TV default groups' };
  }
  return { ok: true, defaultGroupIds };
}
