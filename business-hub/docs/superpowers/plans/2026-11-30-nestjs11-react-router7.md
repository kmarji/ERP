# NestJS 11 and React Router 7 Upgrade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clear 13 of the 15 open Dependabot alerts by moving the backend to NestJS 11 and the web apps to React Router 7.

**Architecture:** Version upgrades only, no behaviour changes. Backend first, then the web apps; each task builds and can be reverted by itself. One deploy at the end.

**Tech Stack:** NestJS 10 → 11 (Express 4 → 5), React Router 6.30 → 7.18, React 18 (unchanged), Node 22 in Docker.

**Spec:** Open alerts at `https://github.com/kmarji/ERP/security/dependabot` on commit `a5cfdbb`: `react-router` ×10, `file-type` ×2, `@nestjs/core` ×1, `minimatch` ×2.

All paths are relative to `business-hub/`.

## Trial results (2026-11-30, scratch copy, throwaway database)

| Check | Result |
|---|---|
| NestJS 11 install | OK (peer warnings only, from the old lockfile) |
| Typecheck | 2 errors, both JWT `expiresIn` typing; fixed as in Task 1 |
| Unit / e2e | 113 / 113 and 255 / 255 pass |
| Boot | `/docs` and `/docs-json` return 200 |
| React Router 7 build | All four routed apps build; `portal` builds with the package removed |
| Not tried | Docker image build, any screen in a browser, `{*splat}` route change |

## Global Constraints

- Versions: `@nestjs/{common,core,platform-express,testing,cli,schematics,jwt,passport,bullmq,swagger}` `^11`; `@nestjs/config` `^4`; `@nestjs/throttler` `^6`; `@nestjs/schedule` `^6`; `@nestjs/event-emitter` `^3`; `@types/express` `^5`; `react-router-dom` `^7.18.7`.
- Do not move to NestJS 12 or React Router 8. Both are out of scope; Router 8 requires React 19.
- Remaining `overrides` in `backend/package.json`: `lodash`, `js-yaml@^4`, `picomatch@^4`, `tmp`, `qs`.
- No `--force` or `--legacy-peer-deps` in the committed state: `npm ci` must pass.
- Work on branch `deps-upgrade`. Push, merge and deploy only when the user says so.

## Review Focus

1. A POST with no body: Express 5 leaves `req.body` undefined. Expect a 400, never a 500. (Test in Task 1.)
2. Tenant context after the route-syntax change: requests must still be tenant-scoped. (Existing `m0-platform` isolation test.)
3. Query strings with brackets (`?a[b]=1`): Express 5 no longer parses them into objects. No client sends them today; do not add `query parser: extended` unless one does.
4. Cross-origin calls from the five apps: CORS preflight must still answer for each tunnel origin. (Task 4.)
5. Deep links and refresh (`/payroll/runs/:id`, `/status/:token`, `/order`): same screen as before. (Task 4.)

---

### Task 1: NestJS 11 backend

**Files:**
- Modify: `backend/package.json`, `backend/package-lock.json`
- Modify: `backend/src/modules/auth/auth.module.ts:16`
- Modify: `backend/src/modules/pos/offline.service.ts:109`
- Modify: `backend/src/app.module.ts:97`
- Create: `backend/test/m19-express5.e2e-spec.ts`

- [ ] **Step 1: Create the branch and keep a way back**, before any image build overwrites the current tags

```bash
git switch -c deps-upgrade
for s in backend backoffice pos storefront careers portal; do docker tag business-hub-$s business-hub-$s:pre-upgrade; done
```

- [ ] **Step 2: Write the test** (it passes on NestJS 10 too; it guards the upgrade)

```ts
import { INestApplication } from '@nestjs/common';
import { createApp, Http } from './helpers';

describe('requests without a body', () => {
  let app: INestApplication;
  let http: Http;
  beforeAll(async () => ({ app, http } = await createApp()));
  afterAll(() => app.close());

  it('answers 400, not 500', async () => {
    await http.post('/auth/login').expect(400);
  });
});
```

- [ ] **Step 3: Edit `package.json`**: set the versions above; delete the `body-parser`, `multer`, `webpack`, `uuid` and `glob@^10` overrides (NestJS 11 pins patched versions or no longer needs them).

- [ ] **Step 4: Install**: `npm install`, then `npm ci --dry-run`. Expected: both exit 0.

- [ ] **Step 5: Fix the two type errors.** In both files import `JwtSignOptions` from `@nestjs/jwt` and cast the configured string to `JwtSignOptions['expiresIn']`.

- [ ] **Step 6: Use Express 5 route syntax**: `forRoutes('*')` → `forRoutes('{*splat}')`.

- [ ] **Step 7: Check versions**: `npm ls @nestjs/core file-type express`. Expected: core ≥ 11.1.18, file-type ≥ 21.3.2, express 5.

- [ ] **Step 8: Static and unit checks**: `npm run typecheck && npm run lint:schema && npm run build && npm test`. Expected: no errors, 113 tests pass.

- [ ] **Step 9: End-to-end on throwaway containers** (the live system keeps running)

```bash
docker run -d --rm --name bh-trial-pg -e POSTGRES_USER=hub -e POSTGRES_PASSWORD=hub -e POSTGRES_DB=business_hub -p 127.0.0.1:55432:5432 postgres:16-alpine
docker run -d --rm --name bh-trial-redis -p 127.0.0.1:56379:6379 redis:7-alpine
until docker exec bh-trial-pg pg_isready -h 127.0.0.1 -U hub -q; do sleep 1; done
export DATABASE_URL=postgresql://hub:hub@127.0.0.1:55432/business_hub REDIS_HOST=127.0.0.1 REDIS_PORT=56379 \
  JWT_SECRET=$(openssl rand -hex 32) BOOTSTRAP_TOKEN=dev-bootstrap-token DATA_ENCRYPTION_KEY=$(openssl rand -base64 32) \
  INTEGRATION_MODE=stub STORAGE_DIR=$(mktemp -d)
npx prisma migrate deploy
npx jest --config ./test/jest-e2e.json --forceExit
docker stop bh-trial-pg bh-trial-redis
```

Expected: 31 suites, 256 tests pass.

- [ ] **Step 10: Build the image** (no restart): `cd ../docker && source ../.tunnel/env && docker compose build backend`. Expected: `Built`.

- [ ] **Step 11: Commit**: `build: upgrade backend to NestJS 11`

### Task 2: Remove the unused router from the employee portal

`portal/src` imports nothing from `react-router-dom`.

**Files:** Modify: `portal/package.json`, `portal/package-lock.json`

- [ ] **Step 1: Confirm**: `grep -rn react-router portal/src portal/vite.config.ts`. Expected: no output.
- [ ] **Step 2: Remove**: `cd portal && npm uninstall react-router-dom`
- [ ] **Step 3: Verify**: `npm run build && npm audit`. Expected: built, 0 vulnerabilities.
- [ ] **Step 4: Commit**: `build: drop unused router from portal`

### Task 3: React Router 7 in the four routed apps

Imports stay as `react-router-dom`. The only splat routes redirect to the absolute path `/`, and there is no `lazy`/`Suspense`, so no source change is expected.

**Files:** Modify: `package.json` and `package-lock.json` in `frontend/`, `pos-app/`, `storefront/`, `careers/`

- [ ] **Step 1: Upgrade and build each**

```bash
for a in frontend pos-app storefront careers; do (cd $a && npm install react-router-dom@^7.18.7 && npm run build) || break; done
```

Expected: four successful builds.

- [ ] **Step 2: Verify**: `npm ls react-router` in each shows ≥ 7.18.0. `npm audit` is clean except `pos-app`, which keeps the `minimatch` development-tool findings.
- [ ] **Step 3: Build the images** (no restart): `cd docker && source ../.tunnel/env && docker compose build backoffice pos storefront careers portal`
- [ ] **Step 4: Commit**: `build: upgrade web apps to React Router 7`

### Task 4: Deploy and check the screens (needs the user's go-ahead)

Rollback: tag each `:pre-upgrade` image (Task 1) back to `:latest`, then `source .tunnel/env && cd docker && docker compose up -d --no-build`.

- [ ] **Step 1: Deploy with the same links**: `source .tunnel/env && cd docker && docker compose up -d`
- [ ] **Step 2: Links and CORS**: every URL in `.tunnel/urls.txt` returns 200, and for each app origin
  `curl -si -X OPTIONS $API_URL/auth/login -H "Origin: <origin>" -H "Access-Control-Request-Method: POST"`
  returns 204 with `access-control-allow-origin: <origin>`.
- [ ] **Step 3: Browser check.** In each app: sign in, click every menu item, refresh on a deep page, use Back, open an unknown URL. Browser console shows no errors.

| App | Also check |
|---|---|
| Back-office | `/payroll` → open a run → refresh; Exceptions link from the owner home (`?id=`) |
| Tablet POS | new order → pay screen → Back; offline sales page |
| Storefront | branch → menu → checkout → tracking link |
| Careers | job page → apply → status link → interview link; save personal details and sign an offer |
| Employee portal | sign in, clock, leave, letters |

- [ ] **Step 4: After the push**, re-read the alerts. Expected: only the 2 `minimatch` alerts. `npm audit` also reports a moderate `glob` advisory under `@nestjs/cli` 11 (development tool); report it if GitHub raises it.
- [ ] **Step 5: Update `CLAUDE.md`** (repository root): "NestJS 10" → "NestJS 11".
