# ThikanaGhor — Backend

API for the property referral dashboard. Express 4 + TypeScript (ESM) + Prisma + PostgreSQL.

---

## Running it locally

```bash
# 1. Start Postgres (host port 5433, so it never clashes with a native install)
docker compose up -d

# 2. Configure
cp .env.example .env
openssl rand -base64 48        # paste into APP_SECRET

# 3. Install, migrate, seed
npm install
npm run prisma:migrate
npm run db:seed                # creates the singleton settings row

# 4. Create the login account (interactive; the password is never echoed)
npm run create:admin

# 5. Run
npm run dev                    # http://localhost:4000
curl http://localhost:4000/api/health
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Watch mode via tsx |
| `npm run build` / `npm start` | Compile to `dist/`, run the compiled output |
| `npm test` | Vitest — unit + integration (integration needs Postgres up) |
| `npm run typecheck` / `lint` / `format` | Static checks |
| `npm run create:admin` | Create an account, or reset an existing one's password |
| `npm run prisma:studio` | Browse the database |
| `npm run db:reset` | Drop, re-migrate and re-seed — **destroys all data** |

`create:admin` also works non-interactively, for a host with no TTY:

```bash
printf 'you@example.com\nYour Name\nyour-password\nyour-password\n' | npm run create:admin
```

## Layout

```
src/
  config/       env (zod-validated), prisma, cookie, cors, constants
  routes/       one router per resource, mounted in index.ts
  controllers/  thin: read req → call service → send response
  services/     business rules + every Prisma call
  validators/   zod schemas; TS types inferred from them
  middlewares/  protect, csrf, validate, rateLimit, security, sanitize, requestId
  utils/        globalError, asyncErrorHandler, money, area, phone, video, apiFeatures
```

Two rules keep the layers honest:

- **Controllers never import Prisma.** They read the request and shape the response.
- **Services never touch `req`/`res`.** That is what makes them unit-testable.

## Response envelope

```jsonc
// success
{ "status": "success", "message": "...", "data": { ... } }

// error (4xx = "fail", 5xx = "error")
{ "status": "fail", "statusCode": 409,
  "code": "PROPERTY_ALREADY_CLOSED",   // stable machine code — the client translates this
  "message": "This deal is already closed",   // English fallback for logs and curl
  "params": { ... },                   // interpolation values, when the message takes any
  "details": { "field": ["..."] },     // Zod validation failures only
  "requestId": "..." }
```

Every code, its HTTP status and its English message live in one registry:
[`src/utils/errorCodes.ts`](src/utils/errorCodes.ts). Raise one with `appError('CODE')` —
params are typed per code, so omitting a required one is a compile error. The status
comes from the registry, so a given failure cannot be a 400 in one module and a 409 in
another.

The frontend mirrors the code list and has a test asserting every code has a Bangla and
an English translation — adding a code here without adding strings there fails that
build, rather than showing a raw identifier to the user.

`requestId` is echoed in the `X-Request-Id` header and appears in every log line for
that request, so a report of "it broke, id abc-123" is enough to find it.

In development the error body also carries `stack` and `originalError`. In production
an unexpected error returns a generic 500 and the detail goes to the log only.

## API

| Method | Path | Notes |
|---|---|---|
| `GET` | `/api/health` | Public. 503 when the database is unreachable |
| `GET` | `/api/auth/csrf` | Public. Call before the first mutation |
| `POST` | `/api/auth/login` \| `/logout` | |
| `GET` | `/api/auth/me` \| `/sessions` | |
| `DELETE` | `/api/auth/sessions` \| `/sessions/:id` | Revoke all others / one |
| `PATCH` | `/api/auth/password` \| `/locale` | Password change rotates the session |
| `GET`/`POST` | `/api/properties` | List: `q`, `status`, `type`, `district`, `priceMin/Max`, `areaMin/Max` + `areaUnit`, `createdFrom/To`, `commissionReceived`, `hasVideo`, `tags`, `sortBy`, `sortOrder`, `page`, `limit` |
| `GET`/`PATCH`/`DELETE` | `/api/properties/:id` | Delete is soft |
| `PATCH` | `/api/properties/:id/status` | Validated against the state machine |
| `POST` | `/api/properties/:id/close` | Requires `finalSalePrice`; computes commission |
| `PATCH` | `/api/properties/:id/commission-received` | |
| `POST` | `/api/properties/:id/restore` | |
| `GET`/`POST` | `/api/buyers` | |
| `GET`/`PATCH`/`DELETE` | `/api/buyers/:id` | |
| `GET` | `/api/buyers/:id/matches` | Scored suggestions with reasons |
| `POST` | `/api/inquiries` | |
| `PATCH`/`DELETE` | `/api/inquiries/:id` | |
| `GET` | `/api/dashboard/stats` | Stat cards |
| `GET` | `/api/dashboard/timeseries?months=12` | Area + line charts |
| `GET` | `/api/dashboard/distribution` | Pie chart |
| `GET` | `/api/dashboard/attention?limit=20` | Deals gone quiet |
| `GET`/`PATCH` | `/api/settings` | |

Every route except `/health` and `/auth/csrf|login|logout` requires a session cookie.
Every non-GET request requires an `X-CSRF-Token` header matching the CSRF cookie.

## Things worth knowing before changing this code

**Money is never a float.** Amounts are `NUMERIC(14,2)` in Postgres, `Decimal` in
code, and **strings** in JSON. `Number(amount)` anywhere in the request path
reintroduces the floating-point error the whole design avoids. All arithmetic goes
through `utils/money.ts`, which rounds once, at the end.

**`embedUrl` is built, never accepted.** It goes straight into an iframe `src`.
`utils/video.ts` allow-lists the host and constructs the URL from a validated id.
A client-supplied `embedUrl` is ignored.

**`CLOSED_WON` is not in the status state machine.** It is reachable only through
`POST /:id/close`, which requires a sale price — otherwise a deal could be marked sold
with no commission recorded, understating earnings.

**Bengali digits are converted only on numeric fields.** A global sanitiser would
rewrite `৫ কাঠা জমি` to `5 কাঠা জমি` and corrupt text the user typed on purpose. See
`utils/bengali.ts`.

**Commission rate is frozen per record at creation.** Changing the default in settings
affects new records only, so renegotiating terms cannot retroactively change what an
in-flight deal is worth.

**Rate-limit counters are in-process.** Correct for one instance. Running two would
make them per-instance and require a shared store (Redis).

## Deployment

- **Database**: Neon. Only `DATABASE_URL` differs from local.
- **API**: Render. Set `TRUST_PROXY=1`, `COOKIE_SECURE=true`, `NODE_ENV=production`,
  and `CORS_ORIGIN` to the exact frontend origin. Build `npm run build && npm run prisma:deploy`,
  start `npm start`.
- **Cookies**: the frontend should proxy `/api/*` to the API through a Vercel rewrite,
  which keeps the session cookie first-party and lets `COOKIE_SAMESITE=lax` stand.
  Going direct cross-site requires `COOKIE_SAMESITE=none` and relies on third-party
  cookies being permitted.
- Startup **fails loudly** if a required env var is missing or still a placeholder.
