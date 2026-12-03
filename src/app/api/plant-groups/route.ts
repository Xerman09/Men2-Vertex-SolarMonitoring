import { NextResponse } from 'next/server';
import { z } from 'zod';
import { accountManager } from '@/lib/account-manager';
import { withGate, parseJsonBody } from '@/lib/gate';
import { RATE_LIMIT_CONFIGS } from '@/lib/rate-limit';
import { createLogger } from '@/lib/logger';
import {
  PLANT_GROUP_ID_REGEX,
  PLANT_GROUP_MAX_MEMBERSHIPS,
  PLANT_GROUP_MEMBER_ID_REGEX,
  PLANT_GROUP_NAME_MAX_LENGTH,
  plantGroupKey,
  type PlantGroup,
} from '@/lib/plant-groups';
import {
  createPlantGroup,
  deletePlantGroup,
  readPlantGroupDefaults,
  readPlantGroups,
  updatePlantGroup,
} from '@/lib/plant-group-store';
import type { SessionData } from '@/lib/session';
import type { AccountSummary } from '@/lib/types';

const log = createLogger('PlantGroupsRoute');

const membershipSchema = z.object({
  accountId: z.string().trim().regex(PLANT_GROUP_MEMBER_ID_REGEX),
  stationId: z.string().trim().regex(PLANT_GROUP_MEMBER_ID_REGEX),
});

const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(PLANT_GROUP_NAME_MAX_LENGTH),
  plants: z.array(membershipSchema).max(PLANT_GROUP_MAX_MEMBERSHIPS).optional(),
});

const updateGroupSchema = z.object({
  id: z.string().trim().regex(PLANT_GROUP_ID_REGEX),
  name: z.string().trim().min(1).max(PLANT_GROUP_NAME_MAX_LENGTH).optional(),
  plants: z.array(membershipSchema).max(PLANT_GROUP_MAX_MEMBERSHIPS).optional(),
});

const deleteQuerySchema = z.object({
  id: z.string().trim().regex(PLANT_GROUP_ID_REGEX),
});

/**
 * Mirrors the /api/deye/accounts consumer scoping rules so a consumer only
 * receives group memberships that resolve to their own authorized stations.
 */
function isConsumerAuthorizedAccount(account: AccountSummary, session: SessionData): boolean {
  const rawAccountId = String(session.accountId || '').trim();
  const cleanAccountId = rawAccountId.startsWith('station-')
    ? rawAccountId.replace('station-', '')
    : rawAccountId;
  const sessionEmail = (session.email || '').trim().toLowerCase();

  return Boolean(
    (rawAccountId &&
      (account.id === rawAccountId ||
        account.directusId === rawAccountId ||
        (cleanAccountId &&
          (account.id === cleanAccountId || account.directusId === cleanAccountId)) ||
        account.plants?.some(
          (plant) =>
            String(plant.stationId) === cleanAccountId ||
            `station-${plant.stationId}` === rawAccountId
        ))) ||
    (account.userId && String(account.userId) === String(session.userId)) ||
    (sessionEmail && account.email && account.email.toLowerCase() === sessionEmail)
  );
}

async function filterGroupsForConsumer(
  groups: PlantGroup[],
  session: SessionData
): Promise<PlantGroup[]> {
  try {
    const accounts = await accountManager.getAccountsSummary(false, session.role);
    const allowed = new Set<string>();
    for (const account of accounts) {
      if (!isConsumerAuthorizedAccount(account, session)) continue;
      for (const plant of account.plants || []) {
        allowed.add(plantGroupKey(account.id, String(plant.stationId)));
      }
    }
    return groups
      .map((group) => ({
        ...group,
        plants: group.plants.filter((plant) =>
          allowed.has(plantGroupKey(plant.accountId, plant.stationId))
        ),
      }))
      .filter((group) => group.plants.length > 0);
  } catch (error) {
    log.warn('Failed resolving consumer plant groups scope', {}, error);
    return [];
  }
}

export const GET = withGate(
  {
    rateLimit: {
      keyPrefix: 'read_plant_groups',
      maxRequests: RATE_LIMIT_CONFIGS.READ_PLANT_GROUPS.maxRequests,
      windowMs: RATE_LIMIT_CONFIGS.READ_PLANT_GROUPS.windowMs,
    },
  },
  async (_req, { session }) => {
    try {
      const allGroups = await readPlantGroups();
      const groups =
        session.role === 'consumer'
          ? await filterGroupsForConsumer(allGroups, session)
          : allGroups;
      const visibleIds = new Set(groups.map((group) => group.id));
      const defaultGroupIds = (await readPlantGroupDefaults()).filter((id) =>
        visibleIds.has(id)
      );
      return NextResponse.json({ groups, defaultGroupIds });
    } catch (error) {
      log.error('Failed reading plant groups', error);
      return NextResponse.json({ error: 'Failed to read plant groups' }, { status: 500 });
    }
  }
);

export const POST = withGate(
  {
    roles: ['admin'],
    rateLimit: {
      keyPrefix: 'plant_group_mutation',
      maxRequests: RATE_LIMIT_CONFIGS.PLANT_GROUP_MUTATION.maxRequests,
      windowMs: RATE_LIMIT_CONFIGS.PLANT_GROUP_MUTATION.windowMs,
    },
  },
  async (req) => {
    const jsonParsed = await parseJsonBody(req);
    if (!jsonParsed.ok) {
      return jsonParsed.errorResponse;
    }

    const parsed = createGroupSchema.safeParse(jsonParsed.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const result = await createPlantGroup(parsed.data);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ group: result.group }, { status: 201 });
  }
);

export const PUT = withGate(
  {
    roles: ['admin'],
    rateLimit: {
      keyPrefix: 'plant_group_mutation',
      maxRequests: RATE_LIMIT_CONFIGS.PLANT_GROUP_MUTATION.maxRequests,
      windowMs: RATE_LIMIT_CONFIGS.PLANT_GROUP_MUTATION.windowMs,
    },
  },
  async (req) => {
    const jsonParsed = await parseJsonBody(req);
    if (!jsonParsed.ok) {
      return jsonParsed.errorResponse;
    }

    const parsed = updateGroupSchema.safeParse(jsonParsed.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { id, name, plants } = parsed.data;
    const result = await updatePlantGroup(id, { name, plants });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ group: result.group });
  }
);

export const PATCH = PUT;

export const DELETE = withGate(
  {
    roles: ['admin'],
    rateLimit: {
      keyPrefix: 'plant_group_mutation',
      maxRequests: RATE_LIMIT_CONFIGS.PLANT_GROUP_MUTATION.maxRequests,
      windowMs: RATE_LIMIT_CONFIGS.PLANT_GROUP_MUTATION.windowMs,
    },
  },
  async (req) => {
    const { searchParams } = new URL(req.url);
    const parsed = deleteQuerySchema.safeParse({ id: searchParams.get('id') ?? '' });
    if (!parsed.success) {
      return NextResponse.json({ error: 'Valid plant group "id" is required' }, { status: 400 });
    }

    const result = await deletePlantGroup(parsed.data.id);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ success: true, id: result.id });
  }
);
