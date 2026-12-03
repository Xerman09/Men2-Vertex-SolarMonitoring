# DSM ? application

## System context

- **What it is:** The VOSolar Next.js application.
- **Entry point:** `npm start` on port 3005.
- **Repository:** mirrored to `Xerman09/Men2-Vertex-SolarMonitoring` (public) from the parent's `system/`.
- **Owns:** accounts, plants, telemetry, tariffs, yield analytics, and TV signage.
- **Depends on:** the DeyeCloud OpenAPI.
- **Status:** active; never place secrets in this tree because the mirror is public.

## Run and validate

```powershell
npm run typecheck
npm run lint
npm test
npm run build
```

Never start the dev server automatically; see `../AGENTS.md`.

