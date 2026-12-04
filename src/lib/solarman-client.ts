/**
 * Solarman / SolarTouch ("Senergytec") classic cloud client.
 *
 * DSM's primary provider is the official Deye Cloud OpenAPI (`deye-client.ts`). This client talks to a
 * *different* platform: the SolarTouch app's cloud (`www.cloudinverter.net`), where the fleet accounts
 * provisioned through the SolarTouch/Solarman white-label app live. The two are not interchangeable.
 *
 * Protocol recovered from SolarTouch 6.17.9 (see `solar-touch/_re/out/API.md`) and verified live against
 * 13 production accounts on 2026-12-04 (see `VERIFIED.md`).
 *
 * Non-negotiables, all verified:
 *  - every request must carry `sign` (unsigned -> HTTP 404 "You do not have permission to access")
 *  - `Authorization: <jwt>` is the raw token; no "Bearer " prefix
 *  - login success is `{"status":"1"}`, a *string*; failure is `0`/`false`
 *  - `cloud_accout` is the API's own misspelling of "account"
 *  - HTTPS is supported even though the app itself uses HTTP
 *
 * This module deliberately has no internal imports so it can run inside Next.js and from a plain
 * Node script alike. Logging is injected.
 */
import { createCipheriv } from 'node:crypto';

/** Static AES-256-CBC key embedded in the SolarTouch APK. Gates clients, not users. */
const SIGN_KEY = '05469137076236813460585715952089';
const SIGN_IV = '5161557162012237';

export const SOLARMAN_DEFAULT_BASE_URL = 'https://www.cloudinverter.net';
const APP_PATH = '/dist/server/api/CodeIgniter/index.php/Senergytec/app/v5/Inverterappapi';
const ALIYUN_PATH = '/dist/server/api/CodeIgniter/index.php/Aliyuniotapi/iot';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_TOKEN_TTL_MS = 300 * 24 * 60 * 60 * 1000;

export type SolarmanParamValue = string | number;
export type SolarmanParams = Record<string, SolarmanParamValue | null | undefined>;

export interface SolarmanClientOptions {
  /** Platform host. The app hard-codes http; HTTPS works and is the default here. */
  baseUrl?: string;
  timeoutMs?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
  /** Injectable clock for tests. */
  now?: () => Date;
  /** Injected logger; keeps this module free of console and of `@/lib/logger`. */
  log?: (message: string, detail?: unknown) => void;
}

export class SolarmanApiError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly payload: unknown;

  constructor(message: string, status: number, endpoint: string, payload: unknown) {
    super(message);
    this.name = 'SolarmanApiError';
    this.status = status;
    this.endpoint = endpoint;
    this.payload = payload;
  }
}

/**
 * Canonical signature: sorted non-empty params joined as `k=v&…`, the static key appended as a salt,
 * AES-256-CBC/PKCS7, base64. Empty, null and undefined values are dropped; arrays collapse to "Array".
 */
export function solarmanSign(params: SolarmanParams): string {
  const plain =
    Object.keys(params)
      .filter((key) => {
        const value = params[key];
        return value !== '' && value !== null && value !== undefined && typeof value !== 'boolean';
      })
      .sort()
      .map((key) => {
        const value = params[key];
        return `${key}=${Array.isArray(value) ? 'Array' : String(value)}`;
      })
      .join('&') + `&${SIGN_KEY}`;

  const cipher = createCipheriv('aes-256-cbc', Buffer.from(SIGN_KEY, 'utf8'), Buffer.from(SIGN_IV, 'utf8'));
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
}

/** Form body exactly as the app builds it: urlencoded params plus an urlencoded `sign`. */
export function buildSolarmanBody(params: SolarmanParams): string {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) continue;
    body.set(key, String(value));
  }
  body.set('sign', solarmanSign(params));
  return body.toString();
}

export interface SolarmanPlant {
  id: string;
  name: string;
  isGroup: boolean;
  status: number;
}

export interface SolarmanDevice {
  id: string;
  sn: string;
  name: string;
  model: string;
  status: number;
  isAliyun: boolean;
  isHybrid: boolean;
  firmware: string;
  protocolVersion: string;
  todayKwh: number | null;
  totalKwh: number | null;
  outputPowerW: number | null;
}

export interface SolarmanPlantTotals {
  goodsId: string | null;
  type: string | null;
  pvTodayKwh: number | null;
  pvTotalKwh: number | null;
  loadTodayKwh: number | null;
  loadTotalKwh: number | null;
  incomeToday: number | null;
  incomeTotal: number | null;
}

export interface SolarmanFlow {
  pvPowerW: number | null;
  loadPowerW: number | null;
  gridPowerW: number | null;
  batteryPowerW: number | null;
  epsPowerW: number | null;
  generatorPowerW: number | null;
  acCoupledPowerW: number | null;
  capacityMode: number | null;
  batterySocPct: number | null;
  batteryVoltageV: number | null;
  workMode: number | null;
  /** LSB-first bits of the 16-bit `Mode` word; see API.md §8 for what each bit drives. */
  statusBits: number[];
  display: string;
}

/** Day charts return 72 samples: 20-minute buckets across 24 h. */
export const SOLARMAN_DAY_BUCKETS = 72;
/** Month charts return one value per calendar day. */
export const SOLARMAN_MONTH_BUCKETS = 31;
/** Year charts return one value per month. */
export const SOLARMAN_YEAR_BUCKETS = 12;

/** Which entity a history query is about: one inverter, or a whole plant/group. */
export interface SolarmanScope {
  /** Internal device id, used by the *Detail*Line endpoints. */
  inverterId?: string;
  /** Plant/group id, used by the Group*Line endpoints. */
  groupId?: string;
  /** Device serial (GoodID); the split/pie endpoint keys on this instead of the id. */
  goodsId?: string;
}

export interface SolarmanDayEnergy {
  todayKwh: number | null;
  /** 72 buckets, kWh per 20 minutes; null where the platform reports no sample. */
  buckets: Array<number | null>;
}

export interface SolarmanPeriodEnergy {
  /** 31 entries for a month, 12 for a year; 0 is a real zero, not "missing". */
  values: number[];
  price: number | null;
  unit: string;
}

/**
 * Self-consumption split. The flat shape comes from the single-inverter endpoint; the group
 * endpoint returns pvdata/loaddata instead, so both are normalised into this one record.
 */
export interface SolarmanEnergySplit {
  production: number | null;
  toGrid: number | null;
  selfConsumption: number | null;
  consumption: number | null;
  fromGrid: number | null;
  selfProduction: number | null;
  batteryCharge: number | null;
  batteryDischarge: number | null;
  feeder: number | null;
  purchased: number | null;
  edayToLoad: number | null;
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toBool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function decodeJwtExpiryMs(token: string): number | null {
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: number };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** `inDate` / `inTime` are submitted in the fleet's operating timezone (Manila), not server local time. */
export function solarmanDateParts(now: Date, timeZone = 'Asia/Manila'): { inDate: string; inTime: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return {
    inDate: `${get('year')}-${get('month')}-${get('day')}`,
    inTime: `${hour}:${get('minute')}:${get('second')}`,
  };
}

/** Decode the 16-bit `Mode` word into LSB-first bits, the way the app's flow diagram consumes it. */
export function decodeStatusBits(mode: unknown): number[] {
  const raw = toNumberOrNull(mode);
  if (raw === null) return [];
  return Number(raw)
    .toString(2)
    .padStart(16, '0')
    .split('')
    .reverse()
    .map(Number);
}

function firstRow(payload: unknown): Record<string, unknown> | undefined {
  const row = Array.isArray(payload) ? payload[0] : payload;
  return row && typeof row === 'object' ? (row as Record<string, unknown>) : undefined;
}

/** Fixed-length series; the platform pads gaps with "" and trims trailing buckets. */
function toSeries(raw: unknown, expectedLength: number): Array<number | null> {
  const source = Array.isArray(raw) ? raw : [];
  return Array.from({ length: expectedLength }, (_, index) => toNumberOrNull(source[index]));
}

function periodEnergy(row: Record<string, unknown> | undefined, expectedLength: number): SolarmanPeriodEnergy {
  const source = Array.isArray(row?.Power) ? (row?.Power as unknown[]) : [];
  return {
    values: Array.from({ length: expectedLength }, (_, index) => toNumberOrNull(source[index]) ?? 0),
    price: toNumberOrNull(row?.Price),
    unit: typeof row?.unit === 'string' ? row.unit : '',
  };
}

/** Single-inverter pies are flat; group pies nest pvdata/loaddata. Normalise both. */
function normaliseSplit(row: Record<string, unknown> | undefined): SolarmanEnergySplit {
  const pv = (row?.pvdata ?? {}) as Record<string, unknown>;
  const load = (row?.loaddata ?? {}) as Record<string, unknown>;
  const flat = row ?? {};
  return {
    production: toNumberOrNull(flat.Production ?? pv.Production),
    toGrid: toNumberOrNull(flat.ToGrid),
    selfConsumption: toNumberOrNull(flat.SelfConsumption),
    consumption: toNumberOrNull(flat.Consumption ?? load.Consumption),
    fromGrid: toNumberOrNull(flat.FromGrid),
    selfProduction: toNumberOrNull(flat.SelfProduction),
    batteryCharge: toNumberOrNull(pv.batChrg),
    batteryDischarge: toNumberOrNull(load.batDischrg),
    feeder: toNumberOrNull(pv.Feeder),
    purchased: toNumberOrNull(load.Purchased),
    edayToLoad: toNumberOrNull(load.EdayToload),
  };
}

interface RequestOptions {
  token?: string;
  baseUrl?: string;
  retryOnNetworkError?: boolean;
}

export class SolarmanClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly log: (message: string, detail?: unknown) => void;
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(options: SolarmanClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? SOLARMAN_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => undefined);
  }

  /** Cached token for an account, or null when absent/expiring within the next hour. */
  getCachedToken(username: string): string | null {
    const entry = this.tokens.get(username);
    if (!entry) return null;
    if (entry.expiresAt - this.now().getTime() < 60 * 60 * 1000) return null;
    return entry.token;
  }

  async login(username: string, password: string, options: { force?: boolean } = {}): Promise<string> {
    if (!options.force) {
      const cached = this.getCachedToken(username);
      if (cached) return cached;
    }
    const payload = await this.request<{ status?: unknown; token?: string }>(
      'UserLogin',
      { username, password },
      { baseUrl: this.baseUrl + APP_PATH },
    );
    const token = payload?.token;
    if (!token || payload.status === 0 || payload.status === '0' || payload.status === false) {
      throw new SolarmanApiError(`Solarman login rejected for "${username}"`, 401, 'UserLogin', payload);
    }
    const expiresAt = decodeJwtExpiryMs(token) ?? this.now().getTime() + DEFAULT_TOKEN_TTL_MS;
    this.tokens.set(username, { token, expiresAt });
    this.log('solarman.login.ok', { username });
    return token;
  }

  /** Accounts created by this one (sub-accounts). Empty array means a single-account member. */
  async listSubAccounts(username: string): Promise<string[]> {
    const token = this.tokenFor(username);
    const payload = await this.request<unknown>('loginCreateby', { username }, { token });
    if (!Array.isArray(payload)) return [];
    return payload
      .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>).name : null))
      .filter((value): value is string => typeof value === 'string');
  }

  async listPlants(username: string): Promise<SolarmanPlant[]> {
    const token = this.tokenFor(username);
    const { inDate, inTime } = solarmanDateParts(this.now());
    const payload = await this.request<{ AllGroupList?: Array<Record<string, unknown>> }>(
      'GroupList',
      { cloud_accout: username, inDate, inTime, language: 'en', inputValue: '' },
      { token },
    );
    const list = Array.isArray(payload?.AllGroupList) ? payload.AllGroupList : [];
    return list.map((row) => ({
      id: String(row.id ?? row.GroupId ?? row.GroupAutoID ?? ''),
      name: typeof row.name === 'string' ? row.name : '',
      isGroup: toBool(row.isGroup),
      status: toNumberOrNull(row.status) ?? 0,
    }));
  }

  async listDevices(username: string, plantId: string): Promise<SolarmanDevice[]> {
    const token = this.tokenFor(username);
    const { inDate, inTime } = solarmanDateParts(this.now());
    const payload = await this.request<unknown>(
      'groupDetailList',
      { cloud_accout: username, inDate, inTime, GroupId: plantId },
      { token },
    );
    const rows = Array.isArray(payload)
      ? payload
      : Array.isArray((payload as { data?: unknown })?.data)
        ? ((payload as { data: unknown[] }).data as unknown[])
        : [];
    return rows.map((raw) => {
      const row = raw as Record<string, unknown>;
      const statistics = (row.statistics ?? {}) as Record<string, unknown>;
      return {
        id: String(row.id ?? ''),
        sn: String(row.GoodID ?? row.GoodsID ?? ''),
        name: String(row.name ?? ''),
        model: String(row.ModelName ?? ''),
        status: toNumberOrNull(row.status) ?? 0,
        isAliyun: toBool(row.isAliyun),
        isHybrid: toBool(row.isHybrid),
        firmware: String(row.Version ?? ''),
        protocolVersion: String(row.protocolVersion ?? ''),
        todayKwh: toNumberOrNull(row.Etoday),
        totalKwh: toNumberOrNull(statistics.eTotal),
        outputPowerW: toNumberOrNull(statistics.outputPower),
      };
    });
  }

  async getPlantTotals(username: string, plantId: string): Promise<SolarmanPlantTotals | null> {
    const token = this.tokenFor(username);
    const { inDate, inTime } = solarmanDateParts(this.now());
    const payload = await this.request<unknown>(
      'groupHybridDetail',
      { inDate, inTime, cloud_accout: username, language: '', groupAutoId: plantId },
      { token },
    );
    const row = (Array.isArray(payload) ? payload[0] : payload) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      goodsId: row.goodsid ? String(row.goodsid) : null,
      type: row.type ? String(row.type) : null,
      pvTodayKwh: toNumberOrNull(row.EPDay),
      pvTotalKwh: toNumberOrNull(row.EPTotal),
      loadTodayKwh: toNumberOrNull(row.ELDay),
      loadTotalKwh: toNumberOrNull(row.ELTotal),
      incomeToday: toNumberOrNull(row.IncomeToday),
      incomeTotal: toNumberOrNull(row.IncomeTotal),
    };
  }

  async getFlow(username: string, goodsId: string): Promise<SolarmanFlow> {
    const token = this.tokenFor(username);
    const row = await this.request<Record<string, unknown>>(
      'getHybridFlowgraph',
      { MemberID: username, GoodsID: goodsId },
      { token },
    );
    const capacityMode = toNumberOrNull(row?.CapacityMode);
    return {
      pvPowerW: toNumberOrNull(row?.TotalDCpower),
      loadPowerW: toNumberOrNull(row?.loadCurrpac),
      gridPowerW: toNumberOrNull(row?.gridCurrpac),
      batteryPowerW: toNumberOrNull(row?.Pbat),
      epsPowerW: toNumberOrNull(row?.epsCurrpac),
      generatorPowerW: toNumberOrNull(row?.genCurrpac),
      acCoupledPowerW: toNumberOrNull(row?.coupleCurrpac),
      capacityMode,
      batterySocPct: capacityMode === 0 || capacityMode === null ? toNumberOrNull(row?.SOC) : null,
      batteryVoltageV: toNumberOrNull(row?.volt),
      workMode: toNumberOrNull(row?.hybridWorkMode),
      statusBits: decodeStatusBits(row?.Mode),
      display: String(row?.display ?? ''),
    };
  }

  /** Raw Aliyun device-shadow registers: `{ "1A18": "1049", ... }`. Same hex namespace as local Modbus. */
  async getDeviceShadow(goodsId: string, pageFetch = 1): Promise<Record<string, string>> {
    const payload = await this.request<Array<Record<string, unknown>>>(
      'getDeviceShadow',
      { GoodsID: goodsId, pageFlage: pageFetch },
      { baseUrl: this.baseUrl + ALIYUN_PATH },
    );
    const registers: Record<string, string> = {};
    if (!Array.isArray(payload)) return registers;
    for (const entry of payload) {
      if (!entry || typeof entry !== 'object') continue;
      for (const [key, value] of Object.entries(entry)) registers[key] = String(value);
    }
    return registers;
  }

  /** Active alarms for a device. The platform returns `{ data: null }` when nothing is wrong. */
  async getActiveAlarms(username: string, goodsId: string): Promise<unknown[]> {
    const token = this.tokenFor(username);
    const payload = await this.request<{ data?: unknown }>(
      'getPvierrorRealtime_v2',
      { GoodsID: goodsId },
      { token },
    );
    if (!payload || !Array.isArray(payload.data)) return [];
    return payload.data;
  }

  /**
   * Day energy: 72 buckets (kWh per 20 minutes) plus the day total.
   * `date` is `YYYY-MM-DD`; omit for today in Manila time.
   */
  async getDayEnergy(username: string, scope: SolarmanScope, date?: string): Promise<SolarmanDayEnergy> {
    this.assertScope(scope);
    const token = this.tokenFor(username);
    const endpoint = scope.inverterId ? 'inverterDetailDayLine' : 'GroupDetailDayLine';
    const payload = await this.request<unknown>(endpoint, this.historyParams(username, scope, date), { token });
    const row = firstRow(payload);
    return {
      todayKwh: toNumberOrNull(row?.EToday ?? row?.Etoday),
      buckets: toSeries(row?.Power, SOLARMAN_DAY_BUCKETS),
    };
  }

  /** Per-day energy for the month containing `date`, with the platform's price and currency unit. */
  async getMonthEnergy(
    username: string,
    scope: SolarmanScope,
    date?: string,
    language = 'en',
  ): Promise<SolarmanPeriodEnergy> {
    this.assertScope(scope);
    const token = this.tokenFor(username);
    const endpoint = scope.inverterId ? 'inverterDetailMonthLine' : 'GroupDetailMonthLine';
    const payload = await this.request<unknown>(endpoint, {
      ...this.historyParams(username, scope, date),
      language,
    }, { token });
    return periodEnergy(firstRow(payload), SOLARMAN_MONTH_BUCKETS);
  }

  /** Per-month energy for the year containing `date`. */
  async getYearEnergy(
    username: string,
    scope: SolarmanScope,
    date?: string,
    language = 'en',
  ): Promise<SolarmanPeriodEnergy> {
    this.assertScope(scope);
    const token = this.tokenFor(username);
    const endpoint = scope.inverterId ? 'inverterDetailYearLine' : 'GroupDetailYearLine';
    const payload = await this.request<unknown>(endpoint, {
      ...this.historyParams(username, scope, date),
      language,
    }, { token });
    return periodEnergy(firstRow(payload), SOLARMAN_YEAR_BUCKETS);
  }

  /**
   * Self-consumption split for the day. A plant/group uses `groupId`; a single inverter uses its
   * serial in `goodsId` (the pie endpoint does not accept the internal device id).
   */
  async getEnergySplit(username: string, scope: SolarmanScope, date?: string): Promise<SolarmanEnergySplit> {
    const token = this.tokenFor(username);
    const { inDate, inTime } = solarmanDateParts(this.now());
    const day = date ?? inDate;

    if (scope.groupId) {
      const payload = await this.request<Record<string, unknown>>(
        'groupDayTwoPieChart',
        { cloud_accout: username, groupAutoId: scope.groupId, inDate: day, inTime },
        { token },
      );
      return normaliseSplit(payload);
    }
    if (scope.goodsId) {
      const payload = await this.request<Record<string, unknown>>(
        'daytwopiechartNew',
        { cloud_accout: username, GoodsID: scope.goodsId, inDate: day, inTime },
        { token },
      );
      return normaliseSplit(payload);
    }
    throw new SolarmanApiError('Split needs groupId or goodsId', 400, 'daytwopiechartNew', null);
  }

  private assertScope(scope: SolarmanScope): void {
    if (!scope.inverterId && !scope.groupId) {
      throw new SolarmanApiError('History scope needs inverterId or groupId', 400, 'history', null);
    }
  }

  private historyParams(username: string, scope: SolarmanScope, date?: string): SolarmanParams {
    const { inDate, inTime } = solarmanDateParts(this.now());
    return {
      cloud_accout: username,
      inDate: date ?? inDate,
      inTime,
      InverterID: scope.inverterId ?? '',
      GroupID: scope.groupId ?? '',
    };
  }

  private tokenFor(username: string): string {
    const cached = this.getCachedToken(username);
    if (!cached) {
      throw new SolarmanApiError(
        `No Solarman session for "${username}" — call login() first`,
        401,
        'session',
        null,
      );
    }
    return cached;
  }

  private async request<T>(endpoint: string, params: SolarmanParams, options: RequestOptions): Promise<T> {
    const url = `${(options.baseUrl ?? this.baseUrl + APP_PATH).replace(/\/+$/, '')}/${endpoint}`;
    const body = buildSolarmanBody(params);
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (options.token) headers.Authorization = options.token;

    const attempt = async (retriesLeft: number): Promise<T> => {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        if (retriesLeft > 0) {
          this.log('solarman.request.retry', { endpoint, reason: String(error) });
          return attempt(retriesLeft - 1);
        }
        throw new SolarmanApiError(
          `Solarman request to ${endpoint} failed: ${error instanceof Error ? error.message : String(error)}`,
          0,
          endpoint,
          null,
        );
      }

      const text = await response.text();
      let payload: unknown = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = text;
      }

      if (!response.ok) {
        const message =
          payload && typeof payload === 'object' && typeof (payload as { message?: unknown }).message === 'string'
            ? String((payload as { message: string }).message)
            : `HTTP ${response.status}`;
        throw new SolarmanApiError(`Solarman ${endpoint}: ${message}`, response.status, endpoint, payload);
      }
      return payload as T;
    };

    return attempt(1);
  }
}

export const solarmanClient = new SolarmanClient();
