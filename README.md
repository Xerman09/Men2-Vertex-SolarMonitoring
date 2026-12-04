# DSM ? application

## System context

- **What it is:** The VOSolar Next.js application.
- **Entry point:** `npm start` on port 3005.
- **Repository:** mirrored to `Xerman09/Men2-Vertex-SolarMonitoring` (public) from the parent's `system/`.
- **Owns:** accounts, plants, telemetry, tariffs, yield analytics, and TV signage.
- **Depends on:** the DeyeCloud OpenAPI, plus (optionally) the Solarman/SolarTouch cloud — see below.
- **Status:** active; never place secrets in this tree because the mirror is public.

## Run and validate

```powershell
npm run typecheck
npm run lint
npm test
npm run build
```

Never start the dev server automatically; see `../AGENTS.md`.

## SolarTouch (Solarman) provider

A second, optional data source. The barangay fleet is provisioned through the SolarTouch app on
`www.cloudinverter.net`, which is a **different platform** from DeyeCloud — those accounts are invisible
to the OpenAPI and carry no appId/appSecret.

- **Enable:** `SOLARMAN_ENABLED=true` plus `SOLARMAN_USERNAMES` (comma separated) and `SOLARMAN_PASSWORD`
  (one shared fleet password). `SOLARMAN_BASE_URL` defaults to `https://www.cloudinverter.net`.
  With the flag off, every Deye path returns byte-identical data.
- **Where it surfaces:** accounts, plants and stations are appended to `/api/deye/accounts`,
  `/api/deye/plants`, `/api/deye/stations` and the fleet aggregate, so Fleet and TV show them. Entries are
  tagged `provider: 'solarman'` with ids prefixed `solarman:`; the fleet scope list labels them.
- **Cost:** one cached snapshot (45 s TTL) backs every surface, so the vendor is polled once per window
  rather than per view. A cold fleet load with 13 accounts takes roughly 2–4 s; an unreachable account
  degrades to `OFFLINE` and never fails the page.
- **Code:** `src/lib/solarman-client.ts` (transport, signing, reads), `solarman-account.ts` (mapping to
  `AccountSummary` / `PlantInfo` / `FleetMatrixNode`), `solarman-fleet.ts` (snapshot, cache, route helpers).
- **Probe:** `npm run probe:solarman` prints the fleet; add `-- --history` for today's totals and the
  energy split. Read-only — it never writes settings.
- **Not implemented:** no database persistence (nothing is written to `iot_solar_*`), no settings writes,
  and the history/analytics endpoints exist in the client but are not yet wired to a page. Plant capacity
  is inferred from the model name (`SE 6KHB` → 6 kW), so treat fleet capacity as approximate.

