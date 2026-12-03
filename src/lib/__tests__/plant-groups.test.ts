import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

interface FakeGroupRow {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface FakeMemberRow {
  id: number;
  group_id: string;
  account_id: string;
  station_id: string;
}

interface FakeDefaultRow {
  id: number;
  group_id: string;
}

describe('plant group Directus store', () => {
  let groups: FakeGroupRow[];
  let members: FakeMemberRow[];
  let defaults: FakeDefaultRow[];
  let nextMemberId: number;
  let nextDefaultId: number;
  let originalBaseUrl: string | undefined;
  let originalApiToken: string | undefined;

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify({ data }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const failure = (status: number, message: string) =>
    new Response(JSON.stringify({ errors: [{ message }] }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    );
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const parts = url.pathname.split('/').filter(Boolean);
    const collection = parts[1];
    const id = parts[2] ? decodeURIComponent(parts[2]) : null;

    const groupsCollection = 'iot_solar_plant_groups';
    const membersCollection = 'iot_solar_plant_group_members';
    const defaultsCollection = 'iot_solar_plant_group_defaults';

    if (method === 'GET' && collection === groupsCollection && !id) {
      return json(groups);
    }
    if (method === 'GET' && collection === membersCollection && !id) {
      const filter = url.searchParams.get('filter[group_id][_eq]');
      return json(filter ? members.filter((row) => row.group_id === filter) : members);
    }
    if (method === 'GET' && collection === defaultsCollection && !id) {
      return json(defaults);
    }

    if (method === 'POST' && collection === groupsCollection) {
      if (
        groups.some(
          (group) =>
            group.id === body.id ||
            group.name.toLowerCase() === String(body.name).toLowerCase()
        )
      ) {
        return failure(400, 'UNIQUE constraint failed: plant_groups.name');
      }
      const row: FakeGroupRow = {
        id: String(body.id),
        name: String(body.name),
        created_at: String(body.created_at || new Date().toISOString()),
        updated_at: String(body.updated_at || new Date().toISOString()),
      };
      groups.push(row);
      return json(row);
    }

    if (method === 'PATCH' && collection === groupsCollection && id) {
      if (
        groups.some(
          (group) =>
            group.id !== id &&
            group.name.toLowerCase() === String(body.name).toLowerCase()
        )
      ) {
        return failure(400, 'UNIQUE constraint failed: plant_groups.name');
      }
      const row = groups.find((group) => group.id === id);
      if (!row) return failure(404, 'Item not found');
      row.name = String(body.name);
      row.updated_at = String(body.updated_at || new Date().toISOString());
      return json(row);
    }

    if (method === 'DELETE' && collection === groupsCollection && id) {
      if (!groups.some((group) => group.id === id)) return failure(404, 'Item not found');
      groups = groups.filter((group) => group.id !== id);
      members = members.filter((member) => member.group_id !== id);
      defaults = defaults.filter((row) => row.group_id !== id);
      return json(null);
    }

    if (method === 'POST' && collection === membersCollection) {
      const rows = Array.isArray(body) ? body : [body];
      for (const item of rows) {
        members.push({
          id: nextMemberId++,
          group_id: String(item.group_id),
          account_id: String(item.account_id),
          station_id: String(item.station_id),
        });
      }
      return json(rows);
    }

    if (method === 'DELETE' && collection === membersCollection && id) {
      members = members.filter((member) => member.id !== Number(id));
      return json(null);
    }

    if (method === 'POST' && collection === defaultsCollection) {
      const rows = Array.isArray(body) ? body : [body];
      for (const item of rows) {
        defaults.push({ id: nextDefaultId++, group_id: String(item.group_id) });
      }
      return json(rows);
    }

    if (method === 'DELETE' && collection === defaultsCollection && id) {
      defaults = defaults.filter((row) => row.id !== Number(id));
      return json(null);
    }

    return failure(404, 'Not found');
  };

  beforeEach(() => {
    groups = [];
    members = [];
    defaults = [];
    nextMemberId = 1;
    nextDefaultId = 1;
    originalBaseUrl = process.env.DIRECTUS_BASE_URL;
    originalApiToken = process.env.DIRECTUS_API_TOKEN;
    process.env.DIRECTUS_BASE_URL = 'http://directus.test';
    process.env.DIRECTUS_API_TOKEN = 'test-token';
    vi.stubGlobal('fetch', fakeFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalBaseUrl === undefined) delete process.env.DIRECTUS_BASE_URL;
    else process.env.DIRECTUS_BASE_URL = originalBaseUrl;
    if (originalApiToken === undefined) delete process.env.DIRECTUS_API_TOKEN;
    else process.env.DIRECTUS_API_TOKEN = originalApiToken;
  });

  it('creates, reads, updates, and deletes groups through Directus', async () => {
    expect(await readPlantGroups()).toEqual([]);

    const created = await createPlantGroup({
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
    expect(await readPlantGroups()).toMatchObject([
      { id: created.group.id, name: 'North Luzon' },
    ]);

    const duplicate = await createPlantGroup({ name: 'north luzon' });
    expect(duplicate).toMatchObject({ ok: false, status: 409 });

    const updated = await updatePlantGroup(created.group.id, {
      name: 'North Luzon Sites',
      plants: [{ accountId: 'acc-b', stationId: 'st-9' }],
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.group.name).toBe('North Luzon Sites');
    expect(updated.group.plants).toEqual([{ accountId: 'acc-b', stationId: 'st-9' }]);

    const missing = await updatePlantGroup(
      'pg_00000000-0000-4000-8000-000000000099',
      { name: 'Nope' }
    );
    expect(missing).toMatchObject({ ok: false, status: 404 });

    expect(await deletePlantGroup(created.group.id)).toMatchObject({ ok: true });
    expect(await readPlantGroups()).toEqual([]);
    expect(await deletePlantGroup(created.group.id)).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it('stores, replaces, and cascades the TV default selection', async () => {
    const north = await createPlantGroup({ name: 'North' });
    const south = await createPlantGroup({ name: 'South' });
    expect(north.ok && south.ok).toBe(true);
    if (!north.ok || !south.ok) return;

    expect(
      await setPlantGroupDefaults([north.group.id, south.group.id, north.group.id])
    ).toMatchObject({
      ok: true,
      defaultGroupIds: [north.group.id, south.group.id],
    });
    expect(await readPlantGroupDefaults()).toEqual([north.group.id, south.group.id]);

    expect(await setPlantGroupDefaults([south.group.id])).toMatchObject({
      ok: true,
      defaultGroupIds: [south.group.id],
    });
    expect(await readPlantGroupDefaults()).toEqual([south.group.id]);

    expect(
      await setPlantGroupDefaults([
        south.group.id,
        'pg_00000000-0000-4000-8000-000000000099',
      ])
    ).toMatchObject({ ok: false, status: 400 });
    expect(await readPlantGroupDefaults()).toEqual([south.group.id]);

    await deletePlantGroup(south.group.id);
    expect(await readPlantGroupDefaults()).toEqual([]);
  });

  it('rejects blank and overlong names', async () => {
    expect(await createPlantGroup({ name: '   ' })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(
      await createPlantGroup({ name: 'x'.repeat(PLANT_GROUP_NAME_MAX_LENGTH + 1) })
    ).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(groups).toEqual([]);
  });
});

