# @tessera/demo-server

Stand-in external REST API for the demo environment (Spec 02, R2.20) and the deterministic generator behind `fixtures/demo/`.

```
pnpm --filter @tessera/demo-server dev            # serve fixtures/demo on DEMO_SERVER_PORT (4500)
pnpm --filter @tessera/demo-server dev -- --mutate  # append movements on every first-page request
pnpm --filter @tessera/demo-server generate       # rewrite fixtures/demo/*.json from the generator
```

Routes:

| Route                              | Returns                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------ |
| `GET /healthz`                     | `{ status: "ok" }`                                                       |
| `GET /api/parties`                 | Array of `{ identifier, name, region }`                                  |
| `GET /api/movements?page=N&size=M` | `{ items, page, size, total, nextPage }`; `size` defaults to 50, max 500 |

With `--mutate` (or `DEMO_SERVER_MUTATE=1`) every request for page 1 first appends three movements with fresh ids dated today, so a scheduled connector run visibly picks up new rows during a demo. `pnpm dev` at the root starts this server beside the web app, API and worker through the Turborepo `dev` task.
