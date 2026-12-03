import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { createLogger } from './logger';
import {
  PLANT_GROUP_MAX_COUNT,
  PLANT_GROUP_MAX_MEMBERSHIPS,
  PLANT_GROUP_NAME_MAX_LENGTH,
  normalizePlantGroupMemberships,
  normalizePlantGroupName,
  parsePlantGroupDefaults,
  parsePlantGroupStore,
  type PlantGroup,
  type PlantGroupMembership,
} from './plant-groups';

const log = createLogger('PlantGroupStore');

const DATABASE_FILENAME = 'dsm.sqlite';
const LEGACY_STORE_FILENAME = 'plant-groups.json';

export type PlantGroupMutationResult =
  { ok: true; group: PlantGroup } | { ok: false; status: 400 | 404 | 409 | 500; error: string };

export type PlantGroupDeleteResult =
  { ok: true; id: string } | { ok: false; status: 404 | 500; error: string };

export type PlantGroupDefaultsResult =
  | { ok: true; defaultGroupIds: string[] }
  | { ok: false; status: 400 | 500; error: string };

interface GroupRow {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface MemberRow {
  group_id: string;
  account_id: string;
  station_id: string;
}

interface CountRow {
  count: number;
}

interface FoundRow {
  found: number;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS plant_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS plant_group_members (
    group_id TEXT NOT NULL REFERENCES plant_groups(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    station_id TEXT NOT NULL,
    PRIMARY KEY (group_id, account_id, station_id)
  );

  CREATE INDEX IF NOT EXISTS idx_plant_group_members_group
    ON plant_group_members(group_id);

  CREATE TABLE IF NOT EXISTS plant_group_defaults (
    group_id TEXT PRIMARY KEY REFERENCES plant_groups(id) ON DELETE CASCADE
  );
`;

const globalForPlantGroupDb = globalThis as unknown as {
  __dsmPlantGroupDbs?: Map<string, DatabaseSync>;
};

function databaseCache(): Map<string, DatabaseSync> {
  if (!globalForPlantGroupDb.__dsmPlantGroupDbs) {
    globalForPlantGroupDb.__dsmPlantGroupDbs = new Map();
  }
  return globalForPlantGroupDb.__dsmPlantGroupDbs;
}

function dataDirectory(): string {
  return process.env.DSM_DATA_DIR || process.env.DSM_PLANT_GROUPS_DIR || process.cwd();
}

export function getPlantGroupDatabasePath(): string {
  const explicit = process.env.DSM_DATABASE_PATH?.trim();
  return explicit ? path.resolve(explicit) : path.resolve(dataDirectory(), DATABASE_FILENAME);
}

function legacyStorePath(): string {
  return path.resolve(dataDirectory(), LEGACY_STORE_FILENAME);
}

function buildGroupId(): string {
  return `pg_${randomUUID()}`;
}

function isUniqueConstraint(error: unknown): boolean {
  return (
    error instanceof Error &&
    /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE/i.test(error.message)
  );
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the original failure.
    }
    throw error;
  }
}

function insertMembers(
  db: DatabaseSync,
  groupId: string,
  memberships: PlantGroupMembership[]
): void {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO plant_group_members (group_id, account_id, station_id) VALUES (?, ?, ?)'
  );
  for (const membership of memberships) {
    insert.run(groupId, membership.accountId, membership.stationId);
  }
}

function migrateLegacyJson(db: DatabaseSync): void {
  const countRow = db.prepare('SELECT COUNT(*) AS count FROM plant_groups').get() as
    | CountRow
    | undefined;
  if (Number(countRow?.count ?? 0) > 0) return;

  const storePath = legacyStorePath();
  if (!fs.existsSync(storePath)) return;

  try {
    const raw = JSON.parse(fs.readFileSync(storePath, 'utf8')) as unknown;
    const groups = parsePlantGroupStore(raw);
    if (groups.length === 0) return;
    const defaultGroupIds = parsePlantGroupDefaults(raw, groups);

    transaction(db, () => {
      const insertGroup = db.prepare(
        'INSERT OR IGNORE INTO plant_groups (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
      );
      for (const group of groups) {
        insertGroup.run(group.id, group.name, group.createdAt, group.updatedAt);
        insertMembers(db, group.id, group.plants);
      }
      const insertDefault = db.prepare(
        'INSERT OR IGNORE INTO plant_group_defaults (group_id) VALUES (?)'
      );
      for (const groupId of defaultGroupIds) {
        insertDefault.run(groupId);
      }
    });

    try {
      fs.renameSync(storePath, `${storePath}.migrated`);
    } catch (renameError) {
      log.warn('Migrated plant groups but could not rename the legacy JSON file', {}, renameError);
    }
    log.info('Migrated plant groups from legacy JSON to SQLite', { groups: groups.length });
  } catch (error) {
    log.warn('Failed migrating legacy plant groups JSON', {}, error);
  }
}

function openDatabase(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrateLegacyJson(db);
  return db;
}

function getDatabase(): DatabaseSync {
  const dbPath = getPlantGroupDatabasePath();
  const cache = databaseCache();
  const existing = cache.get(dbPath);
  if (existing) return existing;
  const db = openDatabase(dbPath);
  cache.set(dbPath, db);
  return db;
}

/** Test/teardown helper: closes every cached SQLite connection. */
export function closePlantGroupDatabase(): void {
  const cache = databaseCache();
  for (const db of cache.values()) {
    try {
      db.close();
    } catch {
      // Ignore close errors during teardown.
    }
  }
  cache.clear();
}

export function readPlantGroups(): PlantGroup[] {
  try {
    const db = getDatabase();
    const groups = db
      .prepare(
        'SELECT id, name, created_at, updated_at FROM plant_groups ORDER BY created_at ASC, rowid ASC'
      )
      .all() as unknown as GroupRow[];
    const members = db
      .prepare(
        'SELECT group_id, account_id, station_id FROM plant_group_members ORDER BY rowid ASC'
      )
      .all() as unknown as MemberRow[];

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
      createdAt: group.created_at,
      updatedAt: group.updated_at,
    }));
  } catch (error) {
    log.error('Failed reading plant groups from SQLite', error);
    return [];
  }
}

export function readPlantGroupDefaults(): string[] {
  try {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT d.group_id AS group_id
         FROM plant_group_defaults d
         INNER JOIN plant_groups g ON g.id = d.group_id
         ORDER BY d.rowid ASC`
      )
      .all() as unknown as Array<{ group_id: string }>;
    return rows.map((row) => row.group_id);
  } catch (error) {
    log.error('Failed reading TV default groups from SQLite', error);
    return [];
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

  try {
    const db = getDatabase();
    const countRow = db.prepare('SELECT COUNT(*) AS count FROM plant_groups').get() as
      | CountRow
      | undefined;
    if (Number(countRow?.count ?? 0) >= PLANT_GROUP_MAX_COUNT) {
      return {
        ok: false,
        status: 409,
        error: `Maximum of ${PLANT_GROUP_MAX_COUNT} plant groups reached`,
      };
    }

    const conflict = db
      .prepare('SELECT 1 AS found FROM plant_groups WHERE name = ? COLLATE NOCASE')
      .get(name) as FoundRow | undefined;
    if (conflict) {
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

    transaction(db, () => {
      db.prepare(
        'INSERT INTO plant_groups (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
      ).run(group.id, group.name, group.createdAt, group.updatedAt);
      insertMembers(db, group.id, group.plants);
    });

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

export function updatePlantGroup(
  id: string,
  updates: UpdatePlantGroupInput
): PlantGroupMutationResult {
  try {
    const db = getDatabase();
    const currentRow = db
      .prepare('SELECT id, name, created_at, updated_at FROM plant_groups WHERE id = ?')
      .get(id) as GroupRow | undefined;
    if (!currentRow) {
      return { ok: false, status: 404, error: 'Plant group not found' };
    }

    const nextName =
      updates.name === undefined
        ? currentRow.name
        : normalizePlantGroupName(updates.name);
    if (!nextName) {
      return {
        ok: false,
        status: 400,
        error: `Group name is required and must be at most ${PLANT_GROUP_NAME_MAX_LENGTH} characters`,
      };
    }

    const conflict = db
      .prepare('SELECT 1 AS found FROM plant_groups WHERE name = ? COLLATE NOCASE AND id <> ?')
      .get(nextName, id) as FoundRow | undefined;
    if (conflict) {
      return {
        ok: false,
        status: 409,
        error: `A plant group named "${nextName}" already exists`,
      };
    }

    let nextPlants: PlantGroupMembership[];
    if (updates.plants === undefined) {
      const memberRows = db
        .prepare(
          'SELECT account_id, station_id FROM plant_group_members WHERE group_id = ? ORDER BY rowid ASC'
        )
        .all(id) as unknown as Array<{ account_id: string; station_id: string }>;
      nextPlants = memberRows.map((row) => ({
        accountId: row.account_id,
        stationId: row.station_id,
      }));
    } else {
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
    const group: PlantGroup = {
      id: currentRow.id,
      name: nextName,
      plants: nextPlants,
      createdAt: currentRow.created_at,
      updatedAt: timestamp,
    };

    transaction(db, () => {
      db.prepare('UPDATE plant_groups SET name = ?, updated_at = ? WHERE id = ?').run(
        group.name,
        group.updatedAt,
        group.id
      );
      db.prepare('DELETE FROM plant_group_members WHERE group_id = ?').run(group.id);
      insertMembers(db, group.id, group.plants);
    });

    return { ok: true, group };
  } catch (error) {
    if (isUniqueConstraint(error)) {
      return { ok: false, status: 409, error: 'A plant group with that name already exists' };
    }
    log.error('Failed updating plant group', error);
    return { ok: false, status: 500, error: 'Failed to persist plant group changes' };
  }
}

export function deletePlantGroup(id: string): PlantGroupDeleteResult {
  try {
    const db = getDatabase();
    const existing = db
      .prepare('SELECT 1 AS found FROM plant_groups WHERE id = ?')
      .get(id) as FoundRow | undefined;
    if (!existing) {
      return { ok: false, status: 404, error: 'Plant group not found' };
    }
    db.prepare('DELETE FROM plant_groups WHERE id = ?').run(id);
    return { ok: true, id };
  } catch (error) {
    log.error('Failed deleting plant group', error);
    return { ok: false, status: 500, error: 'Failed to delete plant group' };
  }
}

export function setPlantGroupDefaults(ids: string[]): PlantGroupDefaultsResult {
  try {
    const db = getDatabase();
    const groupRows = db.prepare('SELECT id FROM plant_groups').all() as unknown as Array<{
      id: string;
    }>;
    const validIds = new Set(groupRows.map((row) => row.id));
    const unknown = ids.filter((id) => !validIds.has(id));
    if (unknown.length > 0) {
      return { ok: false, status: 400, error: 'One or more plant groups do not exist' };
    }

    const defaultGroupIds = Array.from(new Set(ids));
    transaction(db, () => {
      db.prepare('DELETE FROM plant_group_defaults').run();
      const insert = db.prepare('INSERT INTO plant_group_defaults (group_id) VALUES (?)');
      for (const groupId of defaultGroupIds) {
        insert.run(groupId);
      }
    });
    return { ok: true, defaultGroupIds };
  } catch (error) {
    log.error('Failed saving TV default groups', error);
    return { ok: false, status: 500, error: 'Failed to persist TV default groups' };
  }
}
