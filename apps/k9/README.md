# K9

A mobile-first dog-run scheduler. Fully self-contained Express + SQLite app —
its own process, port, and database — living as a sibling app inside the
portfolio repo at `apps/k9/`. It shares nothing with the portfolio
(Next.js) app: no shared dependencies, no shared build step, no shared port.

## Stack

- Node.js + Express (CommonJS, no build step)
- SQLite via `better-sqlite3`
- `multer` for photo uploads
- Vanilla HTML/CSS/JS frontend (`public/`) — no framework, no bundler

## Local development

```bash
cd apps/k9
npm install
cp .env.example .env   # then edit BASIC_AUTH_USER / BASIC_AUTH_PASS
npm start
```

The server prints the port it's listening on (default `4100`). On first boot
it creates `data/k9.sqlite`, runs the migration in
`server/migrations/001_init.sql`, and seeds all 53 dogs from
`server/seed/dogs.seed.json`. This seed step is guarded by a row-count check,
so it's safe to restart the app — it will never duplicate or wipe real data
once dogs exist.

Because the whole app (including `/`, `/api/*`, and `/uploads/*`) sits behind
app-level HTTP Basic Auth, your browser will prompt for the
`BASIC_AUTH_USER` / `BASIC_AUTH_PASS` credentials from `.env` the first time
you open it.

### Why credentials-agnostic asset paths matter

`index.html`, `styles.css`, `app.js`, and every `fetch()` call in `app.js`
use **relative** paths (`api/dogs`, `styles.css`, `uploads/xyz.jpg` — never a
leading `/`). This means the exact same build works unmodified whether it's
opened at the domain root (`http://localhost:4100/`, local dev) or mounted
under a subpath in production (`https://justinteractive.co.uk/k9/`,
via nginx). No `BASE_PATH` env var or build step is needed — don't add
absolute (`/api/...`) paths to the frontend, or it will break under the
subpath in production.

## Data model

- `dogs` — one row per dog. **No hard deletes.** Retiring a dog is a
  `PATCH /api/dogs/:id { "archived": true }`, never a `DELETE`, so keysafe
  codes, addresses, and note history are never silently lost.
- `notes` — free-text note log per dog, newest first.
- `runs` — a calendar-scheduled walk: freeform `title` (e.g.
  "Justin + Nigel AM") + `date` (`YYYY-MM-DD`). Any number of runs can exist
  on the same day. Unlike dogs, runs **can** be deleted outright — they're
  ordinary calendar events with no keysafe/PII risk in a title+date.
- `run_stops` — ordered list of dog IDs per run.

The frontend's landing page is a week-by-week calendar/agenda view (full
history kept, scrollable back indefinitely). Each run renders as a coloured
pill, auto-coloured by scanning its title for the standalone word "AM" or
"PM" (case-insensitive) — no separate time field to keep run creation to
just a title + date.

## API

| Method | Path | Notes |
| --- | --- | --- |
| `GET /api/dogs?includeArchived=true` | List dogs (with embedded notes) |
| `POST /api/dogs` | Create a dog — `name`, `size` (`S`/`M`/`L`), `address` required |
| `PATCH /api/dogs/:id` | Partial update, any subset of fields incl. `archived` |
| `POST /api/dogs/:id/notes` | Append a note — `{ "text": "..." }` |
| `POST /api/dogs/:id/photo` | `multipart/form-data`, field name `photo` |
| `GET /api/runs` | List every run (past + future), each with derived `color` and `dogIds` |
| `POST /api/runs` | Create a run — `{ "title": "...", "date": "YYYY-MM-DD" }` |
| `GET /api/runs/:id` | Single run detail |
| `PATCH /api/runs/:id` | Rename and/or move a run — `{ "title"?, "date"? }` |
| `PUT /api/runs/:id/stops` | `{ dogIds: [...] }` — replaces the ordered stop list |
| `DELETE /api/runs/:id` | Delete a run outright (cascades its stops) |

Request bodies (addresses, keysafe codes, notes) are **never written to
logs** — only `method path status duration` is logged per request.

## Deploying (Plesk, at justinteractive.co.uk/k9/)

The VDS runs Plesk. Its **Git** feature pulls this repo on every push to
`master` (GitHub webhook) and copies it into `httpdocs`; the main site is
built from that, and K9 runs from `httpdocs/apps/k9` as a Node process
under **PM2**, on `127.0.0.1:4100`. Plesk's nginx forwards `/k9/` to it.
Settings and data live outside `httpdocs`, so deploys never touch them.

```
/var/www/vhosts/justinteractive.co.uk/      (the site's system user's home)
├── httpdocs/                 ← Plesk Git deploys the repo here
│   ├── out/                  ← main site (document root)
│   └── apps/k9/              ← K9 code, run by PM2
└── k9-data/
    ├── .env                  ← K9 settings (ENV_FILE)
    ├── k9.sqlite             ← database
    ├── backups/              ← automatic backups (newest 20)
    └── uploads/              ← dog photos
```

### One-time setup

1. **Shell** — Websites & Domains → justinteractive.co.uk → Hosting & DNS
   → Hosting → *SSH access*: `/bin/bash` (not chrooted; a chrooted shell
   can't see the site files, Node or PM2). Note the *system user* name.
2. **Node + PM2** — Plesk → Extensions: make sure **Node.js** is installed
   (it provides `/opt/plesk/node/<version>/bin`). Then as **root** (Plesk →
   Tools & Settings → SSH Terminal):

   ```bash
   /opt/plesk/node/22/bin/npm install -g pm2
   env PATH=$PATH:/opt/plesk/node/22/bin pm2 startup systemd -u SYSTEM_USER --hp /var/www/vhosts/justinteractive.co.uk
   ```

   (Use the Node version you have; `SYSTEM_USER` from step 1. The second
   line makes PM2 restart K9 after a reboot.)
3. **Data + settings** — File Manager, at the top of the webspace (next to
   `httpdocs`): create `k9-data`, upload the database as
   `k9-data/k9.sqlite`, and create `k9-data/.env`:

   ```ini
   NODE_ENV=production
   PORT=4100
   DATA_DIR=/var/www/vhosts/justinteractive.co.uk/k9-data
   UPLOADS_DIR=/var/www/vhosts/justinteractive.co.uk/k9-data/uploads
   BASIC_AUTH_USER=choose-a-login
   BASIC_AUTH_PASS=choose-a-strong-password
   GOOGLE_MAPS_SERVER_KEY=...
   GOOGLE_MAPS_BROWSER_KEY=...
   GOOGLE_MAPS_MAP_ID=...
   ```
4. **Proxy `/k9/`** — Websites & Domains → justinteractive.co.uk → Hosting &
   DNS → Apache & nginx Settings → *Additional nginx directives*:

   ```nginx
   location = /k9 { return 301 /k9/; }
   location /k9/ {
       proxy_pass http://127.0.0.1:4100/;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       client_max_body_size 12m;
   }
   ```

   The trailing slashes matter: nginx strips `/k9` before the request
   reaches the app, and the front end only uses relative paths.
5. **Post deployment actions** — Git → Repository Settings (adjust the Node
   path to your version):

   ```bash
   export PATH=/opt/plesk/node/22/bin:$PATH
   cd /var/www/vhosts/justinteractive.co.uk/httpdocs && npm ci && npm run build
   ENV_FILE=/var/www/vhosts/justinteractive.co.uk/k9-data/.env bash /var/www/vhosts/justinteractive.co.uk/httpdocs/apps/k9/scripts/deploy.sh
   ```

   `scripts/deploy.sh` reinstalls K9's dependencies when they change, backs
   up the database, restarts (or first starts) the PM2 process `k9`, and
   checks it answers. Press **Deploy now** once to start it.
6. **Google browser key** — Google Cloud → Credentials → browser key →
   Website restrictions: add `https://justinteractive.co.uk/k9/*` (keep
   `http://localhost:4100/*` for local use).
7. **Auto-deploy on push** — copy the *Webhook URL* from Plesk's Git page
   into GitHub → repo → Settings → Webhooks → Add webhook (content type
   `application/json`, just the push event).

Back up by hand any time (as the system user):
`ENV_FILE=~/k9-data/.env node ~/httpdocs/apps/k9/scripts/backup-db.js`
Logs: `pm2 logs k9`.

## Security notes

- Change `BASIC_AUTH_USER`/`BASIC_AUTH_PASS` in `.env` before deploying —
  the app logs a warning on boot if it detects the placeholder defaults
  while `NODE_ENV=production`.
- `data/`, `uploads/`, and `.env` are gitignored (see root `.gitignore`) —
  never commit real dog data, photos, or credentials. On the server they
  live in `k9-data/`, outside the deployed folder.
- No hard deletes anywhere in the API — archiving is the only way to retire
  a dog, so mistakes are always recoverable.

## Repo layout

```
apps/k9/
├── package.json
├── .env.example
├── README.md
├── server/
│   ├── index.js          # Express entry: auth, static, routers, seed-on-boot
│   ├── db.js              # opens/creates SQLite, runs migrations
│   ├── migrations/001_init.sql
│   ├── seed/
│   │   ├── dogs.seed.json
│   │   └── seed.js
│   └── routes/
│       ├── dogs.js
│       └── route.js
├── public/                # served as-is, no build step
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── data/                  # gitignored — created at runtime (SQLite file)
└── uploads/                # gitignored — created at runtime (dog photos)
```
