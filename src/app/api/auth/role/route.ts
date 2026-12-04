import { NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import { accountManager, COLLECTIONS } from '@/lib/account-manager';
import { SolarUser, SolarUserStationPermission } from '@/lib/types';
import { verifyPassword } from '@/lib/auth-crypto';
import { checkRateLimit, RATE_LIMIT_CONFIGS } from '@/lib/rate-limit';
import { withGate, parseJsonBody } from '@/lib/gate';
import { createLogger } from '@/lib/logger';
import {
  createSessionToken,
  applySessionCookies,
  SESSION_COOKIE_NAME,
  HOST_SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_SECONDS,
} from '@/lib/session';
import { env } from '@/lib/env';

const log = createLogger('AuthRole');

export const POST = withGate(
  {
    allowUnauthenticated: true,
    rateLimit: {
      keyPrefix: 'auth_login',
      maxRequests: RATE_LIMIT_CONFIGS.AUTH_LOGIN.maxRequests,
      windowMs: RATE_LIMIT_CONFIGS.AUTH_LOGIN.windowMs,
    },
  },
  async (req) => {
    const jsonParsed = await parseJsonBody<{ email?: string; password?: string }>(req);
    if (!jsonParsed.ok) {
      return NextResponse.json(
        { success: false, error: 'Malformed JSON payload' },
        { status: 400 }
      );
    }

    const { email, password } = jsonParsed.data || {};
    if (!email || !password) {
      return NextResponse.json(
        { success: false, error: 'Username/Email and password are required' },
        { status: 400 }
      );
    }

  const inputIdentifier = String(email).trim().toLowerCase();
  const inputPassword = String(password).trim();

  try {
    // 0a. Shared LAN bootstrap operator: iot/iot (or IOT_USERNAME/IOT_PASSWORD).
    const bootstrapUser = (process.env.IOT_USERNAME || 'iot').trim().toLowerCase();
    const bootstrapPassword = process.env.IOT_PASSWORD || 'iot';
    const bootstrapMatches =
      inputIdentifier === bootstrapUser &&
      timingSafeEqual(
        createHash('sha256').update(inputPassword).digest(),
        createHash('sha256').update(bootstrapPassword).digest()
      );
    if (bootstrapMatches) {
      const user = {
        id: 'bootstrap-iot',
        email: 'iot@solar.local',
        name: 'Bootstrap Operator',
        role: 'admin' as const,
      };
      const sessionToken = await createSessionToken({
        userId: user.id,
        email: user.email,
        name: user.name,
        role: 'admin',
      });
      const response = NextResponse.json({ success: true, role: 'admin', user });
      applySessionCookies(response, sessionToken, req);
      return response;
    }
    // 0. Check Master Admin PIN override if configured
    if (
      (inputIdentifier === 'admin' || inputIdentifier === 'root') &&
      env.ADMIN_ACCESS_PIN &&
      verifyPassword(inputPassword, env.ADMIN_ACCESS_PIN)
    ) {
      const user = {
        id: 'master-admin',
        email: 'admin@solar.local',
        name: 'Master Operations Administrator',
        role: 'admin' as const,
      };
      const sessionToken = await createSessionToken({
        userId: user.id,
        email: user.email,
        name: user.name,
        role: 'admin',
      });

      const response = NextResponse.json({
        success: true,
        role: 'admin',
        user,
      });

      applySessionCookies(response, sessionToken, req);

      return response;
    }

    // 1. Check normalized table: iot_solar_users
    try {
      const users = await accountManager.fetchCollection<SolarUser>(COLLECTIONS.USERS);
      if (users && users.length > 0) {
        const matchedUser = users.find((u) => {
          const uEmail = (u.email || '').trim().toLowerCase();
          const uName = (u.username || '').trim().toLowerCase();
          const matchesIdent = uEmail === inputIdentifier || uName === inputIdentifier;
          return matchesIdent && verifyPassword(inputPassword, u.password_hash || '');
        });

        if (matchedUser) {
          const isAdmin =
            matchedUser.role === 'admin' ||
            matchedUser.email.toLowerCase() === 'admin' ||
            matchedUser.username.toLowerCase() === 'admin';

          let assignedStationId: string | undefined;
          try {
            const perms = await accountManager.fetchCollection<SolarUserStationPermission>(
              COLLECTIONS.PERMISSIONS,
              `?filter[user_id][_eq]=${encodeURIComponent(String(matchedUser.id))}`
            );
            if (perms && perms.length > 0) {
              assignedStationId = perms[0].station_id;
            }
          } catch (permErr) {
            log.warn('Permissions lookup non-fatal', { userId: matchedUser.id }, permErr);
          }

          // Resolve matching solar gateway account
          const allAccounts = accountManager.getAllRawAccounts(true);
          const matchedEmail = (matchedUser.email || '').trim().toLowerCase();
          const matchedAcc = allAccounts.find(
            (a) =>
              (matchedEmail && a.email.toLowerCase() === matchedEmail) ||
              (a.directusId && String(a.directusId) === String(matchedUser.id)) ||
              (assignedStationId &&
                a.plants?.some((p) => String(p.stationId) === String(assignedStationId))) ||
              a.id === String(matchedUser.id)
          );

          const resolvedAccountId = matchedAcc
            ? matchedAcc.id
            : assignedStationId
              ? `station-${assignedStationId}`
              : String(matchedUser.id);

          const finalStationId =
            assignedStationId ||
            matchedAcc?.defaultStationId ||
            matchedAcc?.plants?.[0]?.stationId;

          const role = isAdmin ? ('admin' as const) : ('consumer' as const);
          const user = {
            id: matchedUser.id,
            email: matchedUser.email,
            name: matchedUser.full_name || matchedUser.username || (isAdmin ? 'Admin' : 'Customer'),
            role,
            accountId: resolvedAccountId,
            stationId: finalStationId,
          };

          const sessionToken = await createSessionToken({
            userId: user.id,
            email: user.email,
            name: user.name,
            role,
            accountId: user.accountId,
          });

          const response = NextResponse.json({
            success: true,
            role,
            user,
          });

          applySessionCookies(response, sessionToken, req);

          return response;
        }
      }
    } catch (dbErr) {
      log.warn('iot_solar_users lookup failed, falling back to legacy accounts', {}, dbErr);
    }

    // 2. Fallback to legacy iot_solar_accounts or local cache
    const directusRecords = await accountManager.fetchFromDirectus();
    const records: Array<Record<string, unknown>> = directusRecords && directusRecords.length > 0
      ? directusRecords
      : (accountManager.getAllRawAccounts(true) as unknown as Array<Record<string, unknown>>);

    const matched = records.find((row) => {
      const rowEmail = String(row.email || '').trim().toLowerCase();
      const rowName = String(row.name || '').trim().toLowerCase();
      const matchesIdent = rowEmail === inputIdentifier || rowName === inputIdentifier;
      return matchesIdent && verifyPassword(inputPassword, String(row.password || ''));
    });

    if (!matched) {
      return NextResponse.json(
        { success: false, error: 'Invalid username/email or password.' },
        { status: 401 }
      );
    }

    const matchedEmail = String(matched.email || '').trim().toLowerCase();
    const hasAdminPrivilege = Boolean(
      matched.admin === true ||
      matched.admin === 1 ||
      matched.admin === 'true' ||
      matched.admin === '1' ||
      matched.is_admin === true ||
      matched.is_admin === 1 ||
      matched.is_admin === 'true' ||
      matched.is_admin === '1' ||
      matchedEmail === 'admin'
    );

    const allAccounts = accountManager.getAllRawAccounts(true);
    const matchedAcc = allAccounts.find(
      (a) =>
        (matchedEmail && a.email.toLowerCase() === matchedEmail) ||
        (matched.id && (a.id === String(matched.id) || a.directusId === String(matched.id)))
    );

    const role = hasAdminPrivilege ? ('admin' as const) : ('consumer' as const);
    const userId = matched.id !== undefined && matched.id !== null ? String(matched.id) : '1';
    const userEmail = String(matched.email || matched.name || 'user@example.com');
    const userName = String(matched.name || matched.email || (hasAdminPrivilege ? 'Admin' : 'Customer'));
    const resolvedAccountId = matchedAcc ? matchedAcc.id : userId;
    const finalStationId =
      (matched.station_id as string) ||
      matchedAcc?.defaultStationId ||
      matchedAcc?.plants?.[0]?.stationId;

    const user = {
      id: userId,
      email: userEmail,
      name: userName,
      role,
      accountId: resolvedAccountId,
      stationId: finalStationId,
    };

    const sessionToken = await createSessionToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      role,
      accountId: user.accountId,
    });

    const response = NextResponse.json({
      success: true,
      role,
      user,
    });

    applySessionCookies(response, sessionToken, req);

    return response;
  } catch (error) {
    log.error('Authentication error', error, { route: 'auth/role' });
    return NextResponse.json(
      { success: false, error: 'Authentication service error. Please try again.' },
      { status: 500 }
    );
  }
}
);
