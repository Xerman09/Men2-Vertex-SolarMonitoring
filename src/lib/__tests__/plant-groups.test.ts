import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PLANT_GROUP_NAME_MAX_LENGTH,
  filterAccountsByPlantGroupKeys,
  filterPlantGroupsForAccounts,
  getPlantGroupSelectionLabel,
  normalizePlantGroupMemberships,
  normalizePlantGroupName,
  parsePlantGroupIdsParam,
  parsePlantGroupStore,
  plantGroupKey,
  prunePlantGroupSelection,
  resolveSelectedPlantGroupKeys,
  serializePlantGroupIdsParam,
  type PlantGroup,
} from '../plant-groups';
import {
  closePlantGroupDatabase,
  createPlantGroup,
  deletePlantGroup,
  readPlantGroupDefaults,
  readPlantGroups,
  setPlantGroupDefaults,
  updatePlantGroup,
} from '../plant-group-store';
import type { AccountSummary } from '../types';

const GROUP_ID = 'pg_00000000-0000-4000-8000-000000000001';

function makeGroup(overrides: Partial<PlantGroup> = {}): PlantGroup {
  return {
    id: GROUP_ID,
    name: 'North Luzon',
    plants: [
      { accountId: 'acc-a', stationId: 'st-1' },
      { accountId: 'acc-b', stationId: 'st-2' },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeAccounts(): AccountSummary[] {
  const base: AccountSummary = {
    id: 'acc-a',
    name: 'Account A',
    isLive: true,
    stationCount: 2,
    deviceCount: 2,
    inverterCount: 2,
    loggerCount: 0,
    liveSolarPowerKw: 30,
    dailyYieldKwh: 120,
    capacityKw: 100,
    status: 'ONLINE',
    lastPingMs: 10,
    plants: [
      {
        stationId: 'st-1',
        stationName: 'Plant One',
        installedCapacityKw: 60,
        devices: [],
      },
      {
        stationId: 'st-2',
        stationName: 'Plant Two',
        installedCapacityKw: 40,
        devices: [],
      },
    ],
  };
  return [
    base,
    {
      ...base,
      id: 'acc-b',
      name: 'Account B',
      plants: [
        {
          stationId: 'st-2',
          stationName: 'Plant Two B',
          installedCapacityKw: 20,
          devices: [],
        },
      ],
    },
    {
      ...base,
      id: 'acc-c',
      name: 'Account C',
      plants: [
        {
          stationId: 'st-1',
          stationName: 'Plant One (Other Cloud)',
          installedCapacityKw: 10,
          devices: [],
        },
      ],
    },
  ];
}

describe('plant group domain helpers', () => {
  it('normalizes names and rejects invalid or overlong values', () => {
    expect(normalizePlantGroupName('  North   Luzon ')).toBe('North Luzon');
    expect(normalizePlantGroupName('')).toBeNull();
    expect(normalizePlantGroupName('   ')).toBeNull();
    expect(normalizePlantGroupName(42)).toBeNull();
    expect(normalizePlantGroupName('x'.repeat(PLANT_GROUP_NAME_MAX_LENGTH))).toHaveLength(
      PLANT_GROUP_NAME_MAX_LENGTH
    );
    expect(normalizePlantGroupName('x'.repeat(PLANT_GROUP_NAME_MAX_LENGTH + 1))).toBeNull();
  });

  it('deduplicates, sorts, and rejects unsafe membership identifiers', () => {
    const memberships = normalizePlantGroupMemberships([
      { accountId: 'acc-b', stationId: 'st-2' },
      { accountId: 'acc-a', stationId: 'st-1' },
      { accountId: 'acc-a', stationId: 'st-1' },
      { accountId: 'bad id', stationId: 'st-1' },
      { accountId: 'acc-a', stationId: 'st/1' },
      { accountId: 7, stationId: 'st-1' },
      null,
    ]);
    expect(memberships).toEqual([
      { accountId: 'acc-a', stationId: 'st-1' },
      { accountId: 'acc-b', stationId: 'st-2' },
    ]);
  });

  it('drops malformed persisted groups without poisoning valid rows', () => {
    const groups = parsePlantGroupStore({
      version: 1,
      groups: [
        makeGroup(),
        { ...makeGroup(), id: 'not-a-group-id' },
        { ...makeGroup({ name: '' }) },
        'nope',
        makeGroup({ id: 'pg_00000000-0000-4000-8000-000000000001' }),
      ],
    });
    expect(groups).toHaveLength(1);
    expect(groups[0].id).toBe(GROUP_ID);
  });

  it('resolves group selections into membership keys and filters the account tree', () => {
    const group = makeGroup();
    expect(resolveSelectedPlantGroupKeys([group], [])).toBeNull();

    const keys = resolveSelectedPlantGroupKeys([group], [GROUP_ID]);
    expect(keys).not.toBeNull();
    expect([...(keys as Set<string>)]).toEqual([
      plantGroupKey('acc-a', 'st-1'),
      plantGroupKey('acc-b', 'st-2'),
    ]);

    const scoped = filterAccountsByPlantGroupKeys(makeAccounts(), keys);
    expect(scoped.map((account) => account.id)).toEqual(['acc-a', 'acc-b']);
    expect(scoped[0].plants.map((plant) => String(plant.stationId))).toEqual(['st-1']);
    expect(scoped[1].plants.map((plant) => String(plant.stationId))).toEqual(['st-2']);

    // null selection (no groups picked) keeps every plant untouched
    expect(filterAccountsByPlantGroupKeys(makeAccounts(), null)).toHaveLength(3);
  });

  it('only exposes groups whose plants exist in the authorized accounts', () => {
    const group = makeGroup({
      plants: [
        { accountId: 'acc-a', stationId: 'st-1' },
        { accountId: 'acc-b', stationId: 'st-2' },
        { accountId: 'acc-c', stationId: 'st-1' },
        { accountId: 'acc-z', stationId: 'st-404' },
      ],
    });
    const visible = filterPlantGroupsForAccounts([group], makeAccounts().slice(0, 2));
    expect(visible).toHaveLength(1);
    expect(visible[0].plants).toEqual([
      { accountId: 'acc-a', stationId: 'st-1' },
      { accountId: 'acc-b', stationId: 'st-2' },
    ]);

    const orphan = makeGroup({
      id: 'pg_00000000-0000-4000-8000-000000000002',
      name: 'Orphan',
      plants: [{ accountId: 'acc-z', stationId: 'st-404' }],
    });
    expect(filterPlantGroupsForAccounts([orphan], makeAccounts())).toEqual([]);
  });

  it('parses and serializes URL group parameters safely', () => {
    expect(parsePlantGroupIdsParam(null)).toEqual([]);
    expect(parsePlantGroupIdsParam('')).toEqual([]);
    expect(
      parsePlantGroupIdsParam(`${GROUP_ID},not-valid,pg_00000000-0000-4000-8000-000000000002`)
    ).toEqual([GROUP_ID, 'pg_00000000-0000-4000-8000-000000000002']);
    expect(parsePlantGroupIdsParam(`${GROUP_ID},${GROUP_ID}`)).toEqual([GROUP_ID]);
    expect(serializePlantGroupIdsParam([GROUP_ID, 'bad'])).toBe(GROUP_ID);
  });

  it('prunes deleted selections and builds a compact HUD label', () => {
    const otherId = 'pg_00000000-0000-4000-8000-000000000002';
    const group = makeGroup();
    expect(prunePlantGroupSelection([GROUP_ID, otherId], [GROUP_ID])).toEqual([GROUP_ID]);
    expect(prunePlantGroupSelection([GROUP_ID], [])).toEqual([]);

    expect(getPlantGroupSelectionLabel([group], [])).toBe('All Plants');
    expect(getPlantGroupSelectionLabel([group], [GROUP_ID])).toBe('North Luzon');
    expect(getPlantGroupSelectionLabel([group], [GROUP_ID, otherId])).toBe('2 Groups');
    expect(getPlantGroupSelectionLabel([], [GROUP_ID])).toBe('1 Group');
  });
});

describe('plant group file store', () => {
  let tempDir: string;
  let originalDataDir: string | undefined;

  beforeEach(() => {
    originalDataDir = process.env.DSM_DATA_DIR;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsm-plant-groups-'));
    process.env.DSM_DATA_DIR = tempDir;
  });

  afterEach(() => {
    closePlantGroupDatabase();
    if (originalDataDir === undefined) delete process.env.DSM_DATA_DIR;
    else process.env.DSM_DATA_DIR = originalDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates, renames, reassigns, and deletes groups atomically', () => {
    expect(readPlantGroups()).toEqual([]);

    const created = createPlantGroup({
      name: '  North  Luzon ',
      plants: [
        { accountId: 'acc-a', stationId: 'st-1' },
        { accountId: 'acc-a', stationId: 'st-1' },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.group.name).toBe('North Luzon');
    expect(created.group.plants).toEqual([{ accountId: 'acc-a', stationId: 'st-1' }]);
    expect(readPlantGroups()).toHaveLength(1);

    const duplicate = createPlantGroup({ name: 'north luzon' });
    expect(duplicate).toMatchObject({ ok: false, status: 409 });

    const renamed = updatePlantGroup(created.group.id, {
      name: 'North Luzon Sites',
      plants: [{ accountId: 'acc-b', stationId: 'st-9' }],
    });
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.group.name).toBe('North Luzon Sites');
    expect(renamed.group.plants).toEqual([{ accountId: 'acc-b', stationId: 'st-9' }]);

    const missing = updatePlantGroup('pg_00000000-0000-4000-8000-000000000099', {
      name: 'Nope',
    });
    expect(missing).toMatchObject({ ok: false, status: 404 });

    expect(deletePlantGroup(created.group.id).ok).toBe(true);
    expect(readPlantGroups()).toEqual([]);
    expect(deletePlantGroup(created.group.id)).toMatchObject({ ok: false, status: 404 });
  });

  it('rejects blank and overlong names', () => {
    expect(createPlantGroup({ name: '   ' })).toMatchObject({ ok: false, status: 400 });
    expect(createPlantGroup({ name: 'x'.repeat(PLANT_GROUP_NAME_MAX_LENGTH + 1) })).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it('persists and prunes the TV default group selection', () => {
    const first = createPlantGroup({ name: 'North' });
    const second = createPlantGroup({ name: 'South' });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(
      setPlantGroupDefaults([first.group.id, second.group.id, first.group.id])
    ).toMatchObject({
      ok: true,
      defaultGroupIds: [first.group.id, second.group.id],
    });
    expect(readPlantGroupDefaults()).toEqual([first.group.id, second.group.id]);

    // Unrelated group mutations preserve the default selection.
    createPlantGroup({ name: 'East' });
    expect(readPlantGroupDefaults()).toEqual([first.group.id, second.group.id]);

    // Deleting a default group removes it from the default selection.
    deletePlantGroup(second.group.id);
    expect(readPlantGroupDefaults()).toEqual([first.group.id]);

    expect(
      setPlantGroupDefaults([
        first.group.id,
        'pg_00000000-0000-4000-8000-000000000099',
      ])
    ).toMatchObject({ ok: false, status: 400 });
    expect(readPlantGroupDefaults()).toEqual([first.group.id]);

    const rawDb = new DatabaseSync(path.join(tempDir, 'dsm.sqlite'));
    const rows = rawDb
      .prepare('SELECT group_id FROM plant_group_defaults ORDER BY rowid ASC')
      .all() as unknown as Array<{ group_id: string }>;
    rawDb.close();
    expect(rows.map((row) => row.group_id)).toEqual([first.group.id]);
  });

  it('migrates the legacy JSON store into SQLite once', () => {
    const legacyPath = path.join(tempDir, 'plant-groups.json');
    fs.writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 1,
        groups: [
          {
            id: GROUP_ID,
            name: 'Legacy Group',
            plants: [{ accountId: 'acc-legacy', stationId: 'st-legacy' }],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        defaultGroupIds: [GROUP_ID],
      }),
      'utf8'
    );

    expect(readPlantGroups()).toMatchObject([
      {
        id: GROUP_ID,
        name: 'Legacy Group',
        plants: [{ accountId: 'acc-legacy', stationId: 'st-legacy' }],
      },
    ]);
    expect(readPlantGroupDefaults()).toEqual([GROUP_ID]);
    expect(fs.existsSync(legacyPath)).toBe(false);
    expect(fs.existsSync(`${legacyPath}.migrated`)).toBe(true);
  });
});
