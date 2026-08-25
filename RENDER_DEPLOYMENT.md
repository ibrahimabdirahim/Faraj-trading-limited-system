# Render Deployment Guide

## 1. Create the Postgres database

In the Render dashboard: **New → PostgreSQL**. Pick a region close to your users. Once
created, copy its **Internal Database URL** (use the internal one if your web service is
also on Render — it's faster and doesn't leave Render's network).

## 2. Create the web service

**New → Web Service**, connect this repository.

| Setting | Value |
|---|---|
| Build command | `npm run build` |
| Start command | `npx prisma migrate deploy --schema=database/prisma/schema.prisma && npm run start` |
| Pre-deploy / release command | `npx prisma migrate deploy --schema=database/prisma/schema.prisma` |
| Health check path | `/api/health` |
| Instance type | Whatever fits your traffic — this app has no special CPU/memory requirements |

Migrations run in **both** places on purpose: `preDeployCommand` is a paid-plan-only Render
feature, and if it silently isn't active on your plan, the app would otherwise boot against a
schema the code no longer matches (e.g. a `P2022` "column does not exist" error). Running
`prisma migrate deploy` again in the start command is a no-op when it already ran in
`preDeployCommand` — it only ever applies pending migrations, never redoes finished ones.

If a deploy is already failing with `P2022`, the schema is behind right now — don't wait for
the next deploy to self-heal. Run this once, immediately, from your local machine against
Render's Postgres **External Database URL** (Render dashboard → your database → Connections):

```bash
DATABASE_URL="<render-postgres-external-url>" npx prisma migrate deploy --schema=database/prisma/schema.prisma
```

## 3. Required environment variables

| Variable | Value | Notes |
|---|---|---|
| `DATABASE_URL` | The Postgres connection string from step 1 | Required |
| `ADMIN_EMAIL` | The email for the initial admin account | Only read during `npm run setup`/seeding |
| `ADMIN_PASSWORD` | The password for the initial admin account | Only read during seeding — change it via Settings immediately after first login |
| `NODE_ENV` | `production` | Render sets this automatically — no action needed |
| `PORT` | — | Render sets this automatically; `next start` already reads it — no action needed |

None of these should ever be committed — `.env` is gitignored, and `.env.example` documents
the shape with placeholders only.

### Database connection pool sizing

The app uses one long-lived Prisma Client per running instance, whose connection pool defaults
to `num_physical_cpus * 2 + 1` when `DATABASE_URL` doesn't say otherwise — on a small/shared
Render instance that can be a poor fit for your actual Postgres plan's `max_connections`
(visible on the database's own Render dashboard page). If usage grows and you start seeing
connection-pool-timeout or "too many connections" errors (these now fail gracefully with a
"try again" message instead of crashing, but they still mean real requests are failing), add
explicit pool params to `DATABASE_URL`:

```
postgresql://...?connection_limit=5&pool_timeout=20
```

There's no single correct number here — it depends on your Postgres plan's `max_connections`
and how many other things (if any) share that database — so this is a deliberate manual
decision, not something set automatically. As a starting point: pick `connection_limit` low
enough that it, times the number of running app instances (usually 1 here), stays comfortably
under the database's `max_connections`.

## 4. First deploy

1. Push this branch to trigger the first deploy.
2. If you have existing data to bring over (branches, users, historical reports), run the
   data migration script from your local machine, pointed at the new Render Postgres URL:
   ```bash
   DATABASE_URL="<render-postgres-external-url>" SQLITE_PATH="./database/prisma/dev.db" \
     npx tsx scripts/migrate-sqlite-to-postgres.ts
   ```
   (Use the **External** Database URL for this — your local machine isn't on Render's
   internal network.) Skip this step if you're starting fresh.
3. If you skipped the data migration (fresh start) or want the seeded admin account either
   way, run once: `npm run setup` (this is safe to run again later — it's idempotent).
4. Visit the deployed URL, sign in with `ADMIN_EMAIL`/`ADMIN_PASSWORD`, and change the
   password immediately via Settings → My Account.

## 5. Production deployment checklist

- [ ] Render Postgres instance created
- [ ] `DATABASE_URL` set to the Render Postgres connection string
- [ ] `ADMIN_EMAIL` / `ADMIN_PASSWORD` set to real values you control
- [ ] Build command: `npm run build`
- [ ] Start command is EXACTLY `npx prisma migrate deploy --schema=database/prisma/schema.prisma && npm run start` —
      check this in the Render dashboard itself, not just render.yaml: a Start Command set
      manually in the dashboard UI silently overrides render.yaml, and `npm run start` alone
      skips migrations entirely (the app then boots against a stale schema and fails with
      `P2022` the moment code expects a column the database doesn't have yet)
- [ ] Pre-deploy command set to `npx prisma migrate deploy --schema=database/prisma/schema.prisma`
      (belt-and-suspenders with the start command above — see the note in section 2)
- [ ] Health check path set to `/api/health`
- [ ] Existing data migrated (if applicable) via `scripts/migrate-sqlite-to-postgres.ts`
- [ ] Logged in as the seeded admin and changed the password
- [ ] Confirmed real Daily Report submission, PDF/Excel export, and search all work against
      the live Render deployment (not just locally)
- [ ] Old local `dev.db` kept as a backup until the above is confirmed, not deleted immediately

## Rolling back

If something goes wrong after cutover, the old `database/prisma/dev.db` file and the archived
SQLite migrations (`database/prisma/migrations_sqlite_archive/`) are both still on disk,
untouched. Reverting `schema.prisma`'s datasource to `sqlite` and restoring the migrations
folder from the archive returns the app to exactly its pre-migration state.

## Backup & restore (Postgres)

This repo has no application-level backup script — the production database's only backup
mechanism today is whatever Render's managed Postgres provides automatically for the plan set in
`render.yaml` (`plan: starter`). Confirm the actual retention window in the Render dashboard
(Database → Backups) rather than assuming a number, since plan terms can change.

A backup is only worth trusting once a restore from it has actually been tried — not just
scheduled. The exact procedure below was run and verified against this app's real schema (Postgres
17, via `pg_dump`/`pg_restore`, `-F c` custom format): a full dump and restore round-trip
completed in well under a second at this project's current data volume, and every table's row
count matched exactly between source and restored copies (User, Supplier, SupplierPayment,
SupplierGoodsSettlement, BranchGoodsDispatch, AuditLog, Product, Branch).

**To take a manual backup** (in addition to Render's automatic ones — useful right before a risky
migration or manual data fix):
```
pg_dump "$DATABASE_URL" -F c -f faraj-backup-$(date +%Y%m%d%H%M%S).pgdump
```

**To test a restore** — always into a throwaway database, never over a real one:
```
psql "$DATABASE_URL_ADMIN" -c "CREATE DATABASE faraj_restore_test OWNER <db-user>;"
pg_restore -d "<same connection string, database name swapped to faraj_restore_test>" faraj-backup-*.pgdump
# then spot-check row counts against the source, e.g.:
psql "$DATABASE_URL" -tAc 'SELECT COUNT(*) FROM "Supplier";'
psql ".../faraj_restore_test" -tAc 'SELECT COUNT(*) FROM "Supplier";'
psql "$DATABASE_URL_ADMIN" -c "DROP DATABASE faraj_restore_test;"   # clean up afterward
```

**To actually restore production** after real data loss: create a new Render Postgres instance (or
use `pg_restore --clean` against the existing one only if you accept it dropping current objects
first), restore the most recent backup into it, point `DATABASE_URL` at it, then re-run
`npx prisma migrate deploy` before starting the app — a backup taken before a later migration will
be missing newer columns/tables otherwise.

Re-test this restore procedure periodically (e.g. whenever the schema changes significantly), not
just once — a backup mechanism that was verified two years ago against a much older schema is not
the same guarantee as one verified against what's running today.
