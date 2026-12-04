import { describe, expect, it, vi } from 'vitest';
import {
  SOLARMAN_DAY_BUCKETS,
  SOLARMAN_MONTH_BUCKETS,
  SOLARMAN_YEAR_BUCKETS,
  SolarmanApiError,
  SolarmanClient,
  buildSolarmanBody,
  decodeStatusBits,
  solarmanDateParts,
  solarmanSign,
} from '../solarman-client';

// Fixtures are deliberately synthetic: this repository is mirrored publicly, so no real account,
// password, plant id or inverter serial belongs in a test file.
const DEMO_USER = 'acct-demo-1';
const DEMO_PASSWORD = 'S3cret-Test!';
const DEMO_SN = 'SN-DEMO-0001';
const MANILA_NOON_UTC = new Date('2026-12-04T07:30:00Z');

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function fakeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ exp: expSeconds, iss: 'example.invalid' })).toString('base64url');
  return `${header}.${body}.signature`;
}

interface Call {
  url: string;
  body: string;
  authorization: string | undefined;
}

function makeClient(responses: Array<Response | (() => Promise<never>)>) {
  const calls: Call[] = [];
  let index = 0;
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(url), body: String(init.body ?? ''), authorization: headers.Authorization });
    const next = responses[index++];
    if (!next) throw new Error(`unexpected request #${index} to ${url}`);
    if (typeof next === 'function') return next();
    return next;
  }) as unknown as typeof fetch;

  const client = new SolarmanClient({ fetchImpl, now: () => MANILA_NOON_UTC, timeoutMs: 1000 });
  return { client, calls };
}

describe('solarmanSign', () => {
  // Golden vectors produced by the exact algorithm the app uses (module 999._signencrypt).
  it('matches the app signature for a login payload', () => {
    expect(solarmanSign({ username: DEMO_USER, password: DEMO_PASSWORD })).toBe(
      '9gglO+Chv1wXY3LPH+2cyjkPogLf36wQgc1cGz+cZtmECiN9wOA7MawPqK03oSYzxNtm7/jP8h5lIimdru4vkgNdmuu+5Ew8+4cwuJYr3X4=',
    );
  });

  it('drops empty values, so they do not change the signature', () => {
    expect(
      solarmanSign({
        cloud_accout: DEMO_USER,
        inDate: '2026-12-04',
        inTime: '15:30:00',
        language: 'en',
        inputValue: '',
      }),
    ).toBe(
      '6I44bLoPxr/qTTAPrxNlLVs0o2t2ZCt3ySrwjud71f3hZzcZpcLK6/G5ZHCJplZYvpAAjPIAcnBY6hiWCcCB52GW6JuoscmfDvb3t/ZMT+dtaiet0lXCwR7fRjKOLYJVZFVZ9AMUEBVfXC0HONYdCw==',
    );
  });

  it('serialises numeric params as strings', () => {
    expect(solarmanSign({ GoodsID: DEMO_SN, pageFlage: 1 })).toBe(
      'KG7MT9vCg4reaOSNs1CZCL/+MQ8CUCxMk7Z6fEo3GQXk4S73E3CCWgQIIa2IubCJABx7nxl/oYNVEb4Lvg0rT5VZvvHUHgLNoDLzyJeCRG8=',
    );
  });

  it('is order-independent', () => {
    expect(solarmanSign({ a: '1', b: '2' })).toBe(solarmanSign({ b: '2', a: '1' }));
  });

  it('collapses arrays to "Array"', () => {
    expect(solarmanSign({ keys: ['A', 'B'] as unknown as string })).toBe(solarmanSign({ keys: 'Array' as string }));
  });
});

describe('buildSolarmanBody', () => {
  it('carries params plus an urlencoded sign', () => {
    const body = new URLSearchParams(buildSolarmanBody({ username: DEMO_USER, password: DEMO_PASSWORD }));
    expect(body.get('username')).toBe(DEMO_USER);
    expect(body.get('password')).toBe(DEMO_PASSWORD);
    expect(body.get('sign')).toBe(solarmanSign({ username: DEMO_USER, password: DEMO_PASSWORD }));
  });
});

describe('solarmanDateParts', () => {
  it('formats in Manila time, not UTC', () => {
    expect(solarmanDateParts(MANILA_NOON_UTC)).toEqual({ inDate: '2026-12-04', inTime: '15:30:00' });
  });
});

describe('decodeStatusBits', () => {
  it('decodes the observed live Mode=27 into LSB-first bits', () => {
    const bits = decodeStatusBits('27');
    expect(bits.slice(0, 5)).toEqual([1, 1, 0, 1, 1]); // PV1, PV2, EPS, charging
    expect(bits).toHaveLength(16);
  });

  it('returns no bits for an empty mode', () => {
    expect(decodeStatusBits('-')).toEqual([]);
    expect(decodeStatusBits('')).toEqual([]);
  });
});

describe('SolarmanClient.login', () => {
  it('stores the token and reuses it for later calls', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse({ AllGroupList: [] }),
    ]);

    await expect(client.login(DEMO_USER, DEMO_PASSWORD)).resolves.toBe(token);
    await client.listPlants(DEMO_USER);

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain('/Senergytec/app/v5/Inverterappapi/UserLogin');
    expect(calls[0].authorization).toBeUndefined();
    expect(calls[1].authorization).toBe(token);
  });

  it('treats status 0 as a rejection', async () => {
    const { client } = makeClient([jsonResponse({ status: 0 })]);
    await expect(client.login(DEMO_USER, 'wrong')).rejects.toBeInstanceOf(SolarmanApiError);
  });

  it('refreshes a cached token that is about to expire', async () => {
    const first = fakeJwt(Math.floor(MANILA_NOON_UTC.getTime() / 1000) + 60); // expiring in a minute
    const second = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token: first }),
      jsonResponse({ status: '1', token: second }),
    ]);

    await client.login(DEMO_USER, DEMO_PASSWORD);
    await expect(client.login(DEMO_USER, DEMO_PASSWORD)).resolves.toBe(second);
    expect(calls).toHaveLength(2);
  });

  it('surfaces the platform permission error verbatim', async () => {
    const { client } = makeClient([
      jsonResponse({ status: false, message: 'You do not have permission to access' }, 404),
    ]);
    await expect(client.login(DEMO_USER, DEMO_PASSWORD)).rejects.toMatchObject({
      status: 404,
      message: expect.stringContaining('You do not have permission to access'),
    });
  });
});

describe('SolarmanClient reads', () => {
  it('maps GroupList rows to plants', async () => {
    const token = fakeJwt(2000000000);
    const { client } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse({ AllGroupList: [{ id: 'plant-1', name: 'Plant One', isGroup: true, status: 1 }] }),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    await expect(client.listPlants(DEMO_USER)).resolves.toEqual([
      { id: 'plant-1', name: 'Plant One', isGroup: true, status: 1 },
    ]);
  });

  it('maps a device row, coercing numeric strings', async () => {
    const token = fakeJwt(2000000000);
    const { client } = createDeviceClient(token);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    const devices = await client.listDevices(DEMO_USER, 'plant-1');
    expect(devices[0]).toMatchObject({
      sn: DEMO_SN,
      model: 'SE 6KHB-D1/LV-ECO',
      status: 1,
      todayKwh: 16,
      totalKwh: 110,
      outputPowerW: 1525,
      isAliyun: true,
      isHybrid: true,
    });
  });

  it('maps the flow graph and keeps SOC only in capacity mode 0', async () => {
    const token = fakeJwt(2000000000);
    const { client } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse({
        type: '4',
        TotalDCpower: 1525,
        Mode: '27',
        Pbat: '-1130.00',
        SOC: '85',
        connectType: '0',
        epsCurrpac: '0.00',
        gridCurrpac: '0.00',
        loadCurrpac: '395.00',
        genCurrpac: '0.00',
        hybridWorkMode: '0',
        display: '000_110000_1_02',
        volt: '54.00',
      }),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    const flow = await client.getFlow(DEMO_USER, DEMO_SN);
    expect(flow).toMatchObject({
      pvPowerW: 1525,
      loadPowerW: 395,
      gridPowerW: 0,
      batteryPowerW: -1130,
      batterySocPct: 85,
      batteryVoltageV: 54,
      display: '000_110000_1_02',
    });
    expect(flow.statusBits.slice(0, 5)).toEqual([1, 1, 0, 1, 1]);
  });

  it('hides SOC in voltage capacity mode', async () => {
    const token = fakeJwt(2000000000);
    const { client } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse({ CapacityMode: '1', SOC: '', volt: '52.10', Mode: '-' }),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    const flow = await client.getFlow(DEMO_USER, DEMO_SN);
    expect(flow.batterySocPct).toBeNull();
    expect(flow.batteryVoltageV).toBeCloseTo(52.1);
    expect(flow.statusBits).toEqual([]);
  });

  it('flattens Aliyun shadow registers', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse([{ '5020': '0' }, { '1A18': '1049' }, { '5101': 15 }]),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    await expect(client.getDeviceShadow(DEMO_SN)).resolves.toEqual({
      '5020': '0',
      '1A18': '1049',
      '5101': '15',
    });
    expect(calls[1].url).toContain('/Aliyuniotapi/iot/getDeviceShadow');
  });

  it('treats {data:null} alarms as no alarms', async () => {
    const token = fakeJwt(2000000000);
    const { client } = makeClient([jsonResponse({ status: '1', token }), jsonResponse({ data: null })]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    await expect(client.getActiveAlarms(DEMO_USER, DEMO_SN)).resolves.toEqual([]);
  });
});

describe('SolarmanClient transport', () => {
  it('retries once on a network failure', async () => {
    const token = fakeJwt(2000000000);
    let attempts = 0;
    const flaky = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('fetch failed');
      return jsonResponse({ status: '1', token });
    }) as unknown as typeof fetch;
    const client = new SolarmanClient({ fetchImpl: flaky, now: () => MANILA_NOON_UTC });

    await expect(client.login(DEMO_USER, DEMO_PASSWORD)).resolves.toBe(token);
    expect(attempts).toBe(2);
  });

  it('rejects reads without a session', async () => {
    const { client } = makeClient([]);
    await expect(client.listPlants(DEMO_USER)).rejects.toMatchObject({ status: 401 });
  });

  it('never leaks the password into the URL', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([jsonResponse({ status: '1', token })]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    expect(calls[0].url).not.toContain(DEMO_PASSWORD);
    expect(new URLSearchParams(calls[0].body).get('password')).toBe(DEMO_PASSWORD);
  });
});

describe('SolarmanClient history', () => {
  const DEMO_INVERTER = 'device-1';
  const DEMO_PLANT = 'plant-1';

  it('maps a single-inverter day series and pads gaps to 72 buckets', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse([{ InverterID: DEMO_INVERTER, EToday: 18, Power: ['', 1.37, '', 3.31] }]),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    const day = await client.getDayEnergy(DEMO_USER, { inverterId: DEMO_INVERTER });

    expect(day.todayKwh).toBe(18);
    expect(day.buckets).toHaveLength(SOLARMAN_DAY_BUCKETS);
    expect(day.buckets.slice(0, 4)).toEqual([null, 1.37, null, 3.31]);
    expect(day.buckets[SOLARMAN_DAY_BUCKETS - 1]).toBeNull();

    expect(calls[1].url).toContain('/inverterDetailDayLine');
    const body = new URLSearchParams(calls[1].body);
    expect(body.get('InverterID')).toBe(DEMO_INVERTER);
    expect(body.get('GroupID')).toBe('');
    expect(body.get('inDate')).toBe('2026-12-04'); // injected clock, Manila date
  });

  it('maps a plant day series from the group endpoint', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse({ Etoday: 18, Power: [2, 4] }),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    const day = await client.getDayEnergy(DEMO_USER, { groupId: DEMO_PLANT });

    expect(day.todayKwh).toBe(18);
    expect(day.buckets[0]).toBe(2);
    expect(calls[1].url).toContain('/GroupDetailDayLine');
    expect(new URLSearchParams(calls[1].body).get('GroupID')).toBe(DEMO_PLANT);
  });

  it('honours an explicit date instead of the clock', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse([{ EToday: 5, Power: [] }]),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    await client.getDayEnergy(DEMO_USER, { inverterId: DEMO_INVERTER }, '2026-11-30');
    expect(new URLSearchParams(calls[1].body).get('inDate')).toBe('2026-11-30');
  });

  it('maps month and year period energy with price and unit', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse([{ InverterID: DEMO_INVERTER, Power: [21, 20], Price: '12', unit: 'USD' }]),
      jsonResponse([{ InverterID: DEMO_INVERTER, Power: [5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 31, 80], Price: '12', unit: 'USD' }]),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);

    const month = await client.getMonthEnergy(DEMO_USER, { inverterId: DEMO_INVERTER });
    expect(month.values).toHaveLength(SOLARMAN_MONTH_BUCKETS);
    expect(month.values.slice(0, 3)).toEqual([21, 20, 0]);
    expect(month.price).toBe(12);
    expect(month.unit).toBe('USD');
    expect(calls[1].url).toContain('/inverterDetailMonthLine');

    const year = await client.getYearEnergy(DEMO_USER, { inverterId: DEMO_INVERTER });
    expect(year.values).toHaveLength(SOLARMAN_YEAR_BUCKETS);
    expect(year.values[10]).toBe(31);
    expect(calls[2].url).toContain('/inverterDetailYearLine');
  });

  it('normalises the flat single-inverter split', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse({
        Production: '0.00',
        ToGrid: '0.00',
        SelfConsumption: 18,
        Consumption: '15.00',
        FromGrid: '1.00',
        SelfProduction: 14,
      }),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    const split = await client.getEnergySplit(DEMO_USER, { goodsId: DEMO_SN });

    expect(split).toMatchObject({
      production: 0,
      toGrid: 0,
      selfConsumption: 18,
      consumption: 15,
      fromGrid: 1,
      selfProduction: 14,
    });
    expect(split.batteryCharge).toBeNull();
    expect(calls[1].url).toContain('/daytwopiechartNew');
    expect(new URLSearchParams(calls[1].body).get('GoodsID')).toBe(DEMO_SN);
  });

  it('normalises the grouped split from pvdata/loaddata', async () => {
    const token = fakeJwt(2000000000);
    const { client, calls } = makeClient([
      jsonResponse({ status: '1', token }),
      jsonResponse({
        pvdata: { Consumption: 9, Production: 18, batChrg: 8.82, Feeder: 0.18 },
        loaddata: { Consumption: 16, EdayToload: 9, batDischrg: 5.08, Purchased: 1.92 },
      }),
    ]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    const split = await client.getEnergySplit(DEMO_USER, { groupId: DEMO_PLANT });

    expect(split.production).toBe(18);
    expect(split.consumption).toBe(16); // load side, not pv side
    expect(split.batteryCharge).toBeCloseTo(8.82);
    expect(split.batteryDischarge).toBeCloseTo(5.08);
    expect(split.purchased).toBeCloseTo(1.92);
    expect(split.edayToLoad).toBe(9);
    expect(calls[1].url).toContain('/groupDayTwoPieChart');
  });

  it('rejects history queries without a scope', async () => {
    const token = fakeJwt(2000000000);
    const { client } = makeClient([jsonResponse({ status: '1', token })]);
    await client.login(DEMO_USER, DEMO_PASSWORD);
    await expect(client.getDayEnergy(DEMO_USER, {})).rejects.toMatchObject({ status: 400 });
    await expect(client.getEnergySplit(DEMO_USER, {})).rejects.toMatchObject({ status: 400 });
  });
});

function createDeviceClient(token: string) {
  return makeClient([
    jsonResponse({ status: '1', token }),
    jsonResponse([
      {
        id: 'device-1',
        name: 'Demo Inverter',
        GoodID: DEMO_SN,
        ModelName: 'SE 6KHB-D1/LV-ECO',
        status: 1,
        Etoday: 16,
        statistics: { eTotal: 110, hTotal: '192', outputPower: '1525' },
        Version: 'DEMO-FW-0001',
        isAliyun: true,
        isHybrid: true,
        protocolVersion: '8',
      },
    ]),
  ]);
}
