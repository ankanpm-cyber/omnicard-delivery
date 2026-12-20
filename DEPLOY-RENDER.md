# Deploy the Omnicard Delivery Console live on Render (free)

Goal: a public link you can hand to the team, e.g. `https://omnicard-delivery.onrender.com`.

## Part A — Put the code on GitHub (one-time)

1. If you don't have a GitHub account, create one (free) at https://github.com/signup
2. Create a new, **empty** repository:
   - Click the **+** (top-right) → **New repository**
   - Name: `omnicard-dashboard`
   - Visibility: **Private**
   - Do **NOT** tick "Add a README", ".gitignore" or "license" — leave it empty
   - Click **Create repository**
3. Copy the repository URL shown (looks like `https://github.com/<you>/omnicard-dashboard.git`)
4. Push this code to it (run in the project folder):
   ```
   git remote add origin https://github.com/<you>/omnicard-dashboard.git
   git push -u origin main
   ```
   A GitHub sign-in window pops up the first time — approve it. The code uploads.

## Part B — Deploy on Render (free)

5. Go to https://render.com and **Sign up** — use **"Sign in with GitHub"** (simplest; it links your repo)
6. Click **New +** → **Blueprint**
7. Select your **omnicard-dashboard** repo → Render reads `render.yaml` automatically
8. Click **Apply**. Render creates the web app + PostgreSQL and builds it (~3–5 minutes)
9. When the web service shows **Live**, open its URL (e.g. `https://omnicard-delivery.onrender.com`)
   - Log in: `cto@omnicard.app` / `omnicard@123`
   - Share the URL with the team

## Notes

- **Free tier:** the app sleeps after ~15 min idle; the first open then takes ~40s to wake. Fine for a demo.
- **Free database** expires after ~30 days — for a permanent home, upgrade the Render DB or move to AWS later.
- **Turn on AI auto-capture later:** in Render → your web service → **Environment** → add
  `ANTHROPIC_API_KEY = <your key from console.anthropic.com>` → Save. Until then the BRD **upload + attach**
  works; only the automatic field-reading is off.
- **Change demo passwords** before real use: sign in as the CTO/Admin → **Users & Permissions**.
