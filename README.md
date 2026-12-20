# Omnicard — Delivery Console

A full-stack dashboard for tracking Omnicard customization & API-integration
projects: an enriched **Overview** (delivery timeline, portfolio-health gauge,
commercial pipeline, workload, status mix, activity feed), a **Requirements**
register, a **Clients** view, and an admin **Users & Permissions** area with
real login and server-enforced roles.

## Stack
- **Frontend:** vanilla HTML/CSS/JS (no build step), served by the app — `app/public/`
- **Backend:** Node.js + Express REST API — `app/server.js`, `app/db.js`, `app/auth.js`
- **Database:** PostgreSQL (data shared by all logged-in users)
- **Auth:** email + password (bcrypt) → JWT; permissions enforced per API route
- **Packaging:** Docker Compose (`app` + `db`)

## Run locally

```bash
docker compose up -d --build
```

Open **http://localhost:5200**

Stop / reset:

```bash
docker compose down          # stop (keeps data)
docker compose down -v       # stop and wipe the database
```

## Demo logins (password `omnicard@123`)
| Email | Role |
|---|---|
| cto@omnicard.app | Admin (everything, incl. Users) |
| ankan@omnicard.app | Product Manager (add/edit, no admin) |
| rahul@omnicard.app | Developer (edit/update only) |
| sana@omnicard.app | Developer |

Sign in as different people to see permissions change.

## Permissions
| Role | View | Add | Edit/Update | Delete | Manage users |
|---|---|---|---|---|---|
| Admin | ✓ | ✓ | ✓ | ✓ | ✓ |
| Product Manager | ✓ | ✓ | ✓ | – | – |
| Developer | ✓ | – | ✓ | – | – |
| Viewer | ✓ | – | – | – | – |

## Deploying to AWS (outline)
This same Compose stack runs on an EC2 instance (free tier). For a managed
setup: build the `app` image and push to ECR, run it on **App Runner** or
**ECS Fargate**, and point `DATABASE_URL` at **Amazon RDS for PostgreSQL**.
Set a strong `JWT_SECRET` and a real DB password via environment variables.

## API (summary)
- `POST /api/login` · `GET /api/me`
- `GET/POST /api/projects` · `PUT/PATCH/DELETE /api/projects/:id`
- `POST /api/projects/:id/notes` · `POST /api/projects/:id/seen`
- `GET/POST /api/users` · `PUT/DELETE /api/users/:id` (admin)
