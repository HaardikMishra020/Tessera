# @tessera/api

NestJS HTTP entry point. Serves `/api/v1`, authenticates requests, runs every handler inside a tenant scope, and never performs long-running work: anything slow is queued to `@tessera/worker` over BullMQ. Feature modules are shared with the worker; only controllers are active here.
