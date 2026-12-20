# Omnicard Delivery Console — AWS Deployment Handoff (for DevOps)

This is a self-contained internal web app. Everything needed to deploy it is in **this repository** —
you do not need anything else from the product/PM side except the three secrets listed under "Secrets" and
(optionally) a data export from the current Render instance.

**Repo:** `https://github.com/ankanpm-cyber/omnicard-delivery` (branch `main`)

---

## 1. What this app is

| | |
|---|---|
| Frontend | Static HTML/CSS/JS served by the app (no build step) |
| Backend | Node.js + Express (`app/server.js`), listens on `PORT` (default 5200) |
| Database | PostgreSQL (schema + demo seed created automatically on first boot) |
| Auth | email + password (bcrypt) → JWT, signed with `JWT_SECRET` |
| Packaging | Docker. `app/Dockerfile` builds the app image |
| Currently live on | Render (free tier) at https://omnicard-delivery.onrender.com |

The database schema is created on startup (`app/db.js` → `init()`), and demo data is seeded **only if the
users table is empty**. So a fresh database needs no manual migration — just start the app.

---

## 2. Secrets to set (the only things not in the repo)

| Variable | What it is | How to generate |
|---|---|---|
| `JWT_SECRET` | signs login sessions | `openssl rand -hex 32` |
| `POSTGRES_PASSWORD` | database password | any long random string |
| `DATABASE_URL` | full Postgres connection string | `postgres://USER:PASSWORD@HOST:5432/DBNAME` (built for you in the compose option) |

Optional: `ANTHROPIC_API_KEY` — only if the BRD AI auto-capture feature is turned on later. Leave unset = feature stays off, app works fine.

`app/db.js` uses SSL automatically when the DB host is **not** local (`useSSL = !isLocal`). For RDS, keep SSL on.

---

## 3. Recommended: single EC2 instance + Docker Compose

Closest to "run it on our own server." One box runs app + Postgres + Caddy (automatic HTTPS). The repo already
contains `docker-compose.prod.yml` and a `Caddyfile` for exactly this.

1. Launch an EC2 instance (Amazon Linux 2023 or Ubuntu; t3.small is comfortable, t3.micro works / free-tier eligible).
2. Security group: open inbound **80** and **443** (and 22 for your SSH).
3. Install Docker + Docker Compose plugin.
4. Point a DNS record (e.g. `delivery.yourcompany.com`) at the instance's public IP.
5. Clone and configure:
   ```bash
   git clone https://github.com/ankanpm-cyber/omnicard-delivery.git
   cd omnicard-delivery
   cp .env.example .env
   # edit .env: set POSTGRES_PASSWORD, JWT_SECRET, and SITE_ADDRESS=delivery.yourcompany.com
   docker compose -f docker-compose.prod.yml --env-file .env up -d --build
   ```
6. Caddy fetches a free HTTPS certificate automatically for the domain in `SITE_ADDRESS`.
   The app's Postgres data persists in the `omnicard_db` Docker volume.

That's the whole deployment. Updates later: `git pull && docker compose -f docker-compose.prod.yml --env-file .env up -d --build`.

**Backups:** schedule `pg_dump` of the `db` service (or snapshot the `omnicard_db` volume) to S3. This is the one
ongoing responsibility — the free Render instance does not back up, so AWS is actually safer here if backups are set up.

---

## 4. Alternative: managed AWS services (ECS/App Runner + RDS)

If you prefer managed over a single box:

- **App:** build `app/Dockerfile`, push to ECR, run on **App Runner** or **ECS Fargate**.
- **Database:** **RDS PostgreSQL** (db.t4g.micro is plenty). Keep SSL on.
- Set env vars on the service: `DATABASE_URL` (the RDS endpoint), `JWT_SECRET`, `PORT=5200`.
- Put it behind an ALB (App Runner gives HTTPS out of the box).

Same image, same env vars — only the orchestration differs. No code changes needed.

---

## 5. Carrying over the current live data (optional)

If you want the data currently on Render (users, deliverables, notes) rather than a fresh seed:

1. From Render → the `omnicard-db` database → copy its **External Connection string**.
2. `pg_dump "<render-external-url>" > omnicard.sql`
3. Restore into the new AWS database: `psql "<new-DATABASE_URL>" < omnicard.sql`

If you skip this, the app seeds its own demo data on first boot and the team re-enters real data on AWS.

---

## 6. Ports / health

- App listens on `PORT` (default **5200**). In the compose setup only Caddy is exposed to the internet; the app and DB stay on the internal Docker network.
- Health check: `GET /` returns 200 when the app is up. Logs: `docker compose -f docker-compose.prod.yml logs -f app`.

---

*Questions on the app itself (features, schema) can go back to the product side. This doc + the repo are everything DevOps needs to deploy.*
