import { NextResponse } from 'next/server';
import { z } from 'zod';
import { accountManager } from '@/lib/account-manager';
import { getSolarmanSnapshot } from '@/lib/solarman-fleet';
import { ACCOUNT_ID_REGEX } from '@/lib/session';
import { isValidDeyeBaseUrl } from '@/lib/url-validator';
import { withGate, requireAdminSession, parseJsonBody } from '@/lib/gate';
import { RATE_LIMIT_CONFIGS } from '@/lib/rate-limit';
import { createLogger } from '@/lib/logger';

const log = createLogger('AccountsRoute');

export const addAccountSchema = z.object({
  name: z.string().min(1, 'Field "name" is required'),
  appId: z.string().min(1, 'Field "appId" is required'),
  appSecret: z.string().min(1, 'Field "appSecret" is required'),
  email: z.string().email('Valid email is required'),
  password: z.string().min(1, 'Field "password" is required'),
  baseUrl: z.string().optional(),
  defaultStationId: z.string().optional(),
  defaultDeviceSn: z.string().optional(),
  enabled: z.boolean().optional(),
});

export const updateAccountSchema = z.object({
  id: z.string().regex(ACCOUNT_ID_REGEX, 'Valid alphanumeric "id" is required to update account'),
  name: z.string().optional(),
  appId: z.string().optional(),
  appSecret: z.string().optional(),
  email: z.string().email().optional(),
  password: z.string().optional(),
  baseUrl: z.string().optional(),
  defaultStationId: z.string().optional(),
  defaultDeviceSn: z.string().optional(),
  enabled: z.boolean().optional(),
});

export const GET = withGate(
  {
    allowUnauthenticated: true,
    rateLimit: {
      keyPrefix: 'read_accounts',
      maxRequests: RATE_LIMIT_CONFIGS.READ_ACCOUNTS.maxRequests,
      windowMs: RATE_LIMIT_CONFIGS.READ_ACCOUNTS.windowMs,
    },
  },
  async (req, { session }) => {
    try {
      const { searchParams } = new URL(req.url);
      const forceSync = searchParams.get('sync') === 'true' || searchParams.get('force') === 'true';
      const deyeAccounts = await accountManager.getAccountsSummary(forceSync, session?.role);
      // SolarTouch accounts live on a different platform and are not in the Deye store, so they are
      // appended here (tagged provider: 'solarman'). Disabled -> empty list, Deye accounts unchanged.
      const solarmanSnapshot = await getSolarmanSnapshot();
      const accounts = [...deyeAccounts, ...solarmanSnapshot.accounts];
      const directus = accountManager.getDirectusHealth();

      // Consumer role is strictly scoped to their assigned account metadata
      if (session?.role === 'consumer') {
        const cleanSessionId = session.accountId?.startsWith('station-')
          ? session.accountId.replace('station-', '')
          : session.accountId;

        const consumerAccounts = accounts.filter((a) => {
          return (
            (session.accountId &&
              (a.id === session.accountId ||
                a.directusId === session.accountId ||
                (cleanSessionId && (a.directusId === cleanSessionId || a.id === cleanSessionId)) ||
                a.plants?.some(
                  (p) =>
                    String(p.stationId) === cleanSessionId ||
                    `station-${p.stationId}` === session.accountId
                ))) ||
            (a.userId && String(a.userId) === String(session.userId)) ||
            (session.email && a.email && a.email.toLowerCase() === session.email.toLowerCase())
          );
        });
        const nonDemoFallback = accounts.filter((a) => !a.isDemo);
        const resolvedConsumerAccounts =
          consumerAccounts.length > 0
            ? consumerAccounts
            : nonDemoFallback.length > 0
            ? nonDemoFallback
            : accounts;
        return NextResponse.json({
          total: resolvedConsumerAccounts.length,
          accounts: resolvedConsumerAccounts,
          directus,
        });
      }

      // Demo accounts are restricted exclusively to the admin account
      const nonDemo = accounts.filter((a) => !a.isDemo);
      const authorizedAccounts =
        session?.role === 'admin'
          ? accounts
          : nonDemo.length > 0
          ? nonDemo
          : accounts;

      return NextResponse.json({
        total: authorizedAccounts.length,
        accounts: authorizedAccounts,
        directus,
      });
    } catch (error) {
      log.error('Failed getting accounts summary', error, { route: 'accounts' });
      return NextResponse.json(
        { error: 'Failed to retrieve multi-account status' },
        { status: 500 }
      );
    }
  }
);

export async function POST(req: Request) {
  const { errorResponse } = await requireAdminSession(req);
  if (errorResponse) {
    return errorResponse;
  }

  const jsonParsed = await parseJsonBody(req);
  if (!jsonParsed.ok) {
    return jsonParsed.errorResponse;
  }

  const parsed = addAccountSchema.safeParse(jsonParsed.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const data = parsed.data;

  // SSRF prevention: ensure target baseUrl is valid
  if (data.baseUrl && !isValidDeyeBaseUrl(data.baseUrl)) {
    return NextResponse.json(
      {
        error:
          'Invalid or prohibited baseUrl. Must be an approved HTTPS DeyeCloud developer endpoint (e.g. https://api.deyecloud.com).',
      },
      { status: 400 }
    );
  }

  try {
    const result = await accountManager.addAccount(data);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    log.error('Failed adding account', error, { route: 'accounts' });
    return NextResponse.json(
      { error: 'Failed to add account and discover plants' },
      { status: 500 }
    );
  }
}

export async function PUT(req: Request) {
  const { errorResponse } = await requireAdminSession(req);
  if (errorResponse) {
    return errorResponse;
  }

  const jsonParsed = await parseJsonBody(req);
  if (!jsonParsed.ok) {
    return jsonParsed.errorResponse;
  }

  const parsed = updateAccountSchema.safeParse(jsonParsed.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { id, ...updates } = parsed.data;

  if (updates.baseUrl && !isValidDeyeBaseUrl(updates.baseUrl)) {
    return NextResponse.json(
      {
        error: 'Invalid or prohibited baseUrl. Must be an approved HTTPS DeyeCloud endpoint.',
      },
      { status: 400 }
    );
  }

  try {
    const result = await accountManager.updateAccount(id, updates);
    if (!result.success) {
      return NextResponse.json({ error: `Account "${id}" not found` }, { status: 404 });
    }
    return NextResponse.json(result);
  } catch (error) {
    log.error('Failed updating account', error, { route: 'accounts', id });
    return NextResponse.json(
      { error: 'Failed to update account' },
      { status: 500 }
    );
  }
}

export const PATCH = PUT;

export async function DELETE(req: Request) {
  const { errorResponse } = await requireAdminSession(req);
  if (errorResponse) {
    return errorResponse;
  }

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id || !ACCOUNT_ID_REGEX.test(id)) {
      return NextResponse.json(
        { error: 'Valid alphanumeric query parameter "id" is required to delete account' },
        { status: 400 }
      );
    }

    const result = await accountManager.deleteAccount(id);
    if (!result.success) {
      return NextResponse.json({ error: `Account "${id}" not found` }, { status: 404 });
    }
    return NextResponse.json(result);
  } catch (error) {
    log.error('Failed deleting account', error, { route: 'accounts' });
    return NextResponse.json(
      { error: 'Failed to delete account' },
      { status: 500 }
    );
  }
}
