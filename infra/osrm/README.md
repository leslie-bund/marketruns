# OSRM routing

## Replacement logistics (ADR-0039–0044)

The replacement planner requires current map-backed OSRM distance, duration, stop order, and geometry. Unavailable or expired routing produces **no quote or proposal**; it never falls back to straight-line or static estimates. The acceptance rehearsal uses local OSRM as required by `docs/runbooks/logistics-overhaul-local-rehearsal.md`.

A separate opt-in integration test can exercise the real public demo engine without substituting it for acceptance:

```sh
OSRM_LIVE_TEST_BASE_URL=https://router.project-osrm.org \
  pnpm --filter @market-runs/edge exec vitest run test/logistics-route-planner.test.ts
```

The demo server has no SLA and is used only when explicitly requested. The default test binding keeps network routing disabled.

## Legacy local development

The legacy RunDO flow called routing once at checkout and cached per-stop legs and trip totals in RunDO. Its local dev config points at the free public demo server — `https://router.project-osrm.org`, no key, demo usage policy — via `OSRM_BASE_URL` in `infra/wrangler.edge.toml`. The legacy flow can fall back to `MarketConfig.floorRate`; that behavior is not replacement acceptance.

Staging may explicitly use `https://router.project-osrm.org` for limited functional testing, subject to its demo usage policy and without SLA. That choice sends route coordinates to the public demo and does not establish replacement acceptance. Production must use a self-hosted deployment and set `OSRM_BASE_URL` accordingly.

## Legacy coordinates

Stop and delivery names resolve through `MarketConfig.geo` (market center, named exchange points, named muster points). Buyer plus-code delivery decodes via the pure `plusCodeToLocation` in `@market-runs/domain` — short codes recover against the market center.
