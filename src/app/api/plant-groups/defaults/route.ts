import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withGate, parseJsonBody } from '@/lib/gate';
import { RATE_LIMIT_CONFIGS } from '@/lib/rate-limit';
import { PLANT_GROUP_ID_REGEX, PLANT_GROUP_MAX_COUNT } from '@/lib/plant-groups';
import { setPlantGroupDefaults } from '@/lib/plant-group-store';

const defaultsSchema = z.object({
  defaultGroupIds: z
    .array(z.string().trim().regex(PLANT_GROUP_ID_REGEX))
    .max(PLANT_GROUP_MAX_COUNT),
});

export const PUT = withGate(
  {
    roles: ['admin'],
    rateLimit: {
      keyPrefix: 'plant_group_defaults_mutation',
      maxRequests: RATE_LIMIT_CONFIGS.PLANT_GROUP_MUTATION.maxRequests,
      windowMs: RATE_LIMIT_CONFIGS.PLANT_GROUP_MUTATION.windowMs,
    },
  },
  async (req) => {
    const jsonParsed = await parseJsonBody(req);
    if (!jsonParsed.ok) {
      return jsonParsed.errorResponse;
    }

    const parsed = defaultsSchema.safeParse(jsonParsed.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const result = await setPlantGroupDefaults(parsed.data.defaultGroupIds);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ defaultGroupIds: result.defaultGroupIds });
  }
);
