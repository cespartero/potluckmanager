# Potluck organiser

A small self-hosted web app for organising potlucks. The host sets a date, picks the courses (entrées, mains, desserts, drinks…) and optionally how many dishes would cover each one, then shares one link. Friends open it, type a first name, and add what they're bringing. A gingham "table" lists each course's dishes and who's bringing them, with "more needed" slots so gaps like desserts or drinks stand out.

- **No accounts.** The host gets a secret host link. Guests get a guest link and just enter a first name; their device remembers them so they can edit or remove only their own dishes. The host can edit or remove any dish.
- **Courses with optional targets.** Each course can have a target count, or none (it then just lists who's bringing what). Targets and courses can be changed after the potluck is created.
- **Guest-added courses** (the host can turn this off), **dietary tags** (V, VG, GF, DF, nuts), a **duplicate dish warning**, a **coverage view** of what's still needed, and **Copy summary** for pasting into a group chat.
- One Node.js process and one SQLite file. No npm dependencies, no external database.

## Deploy on Portainer

### Option A: build from this repository (simplest)

1. In Portainer, go to **Stacks → Add stack**.
2. Name it `potluck` and choose **Repository**.
3. Repository URL: `https://github.com/cespartero/potluckmanager`, reference `refs/heads/main`, compose path `docker-compose.yml`.
4. Optional environment variables (in the stack's **Environment variables** section):
   - `PUBLIC_URL`: the address friends use to reach the site, such as `https://potluck.example.com` or `http://203.0.113.5:8080`. Guest links, host links and **Copy summary** are built from it. Without it, links use whatever address you opened the site on, which is often a local IP that won't work for guests.
   - `POTLUCK_PORT`: the host port to publish on (default `8080`).
   - `CREATE_CODE`: if set, people must enter this code to start a new potluck. Guests never need it. **Set this, with a long code, if the site is reachable from the internet.**
   - `TRUST_PROXY`: leave at the default (`1`) behind Cloudflare or a reverse proxy, so rate limits apply per visitor. Set it to `0` only if the container is reachable directly from the internet with no proxy in front.
5. **Deploy the stack**. The app is at `http://<your-server>:8080`.

To update after new commits, open the stack and click **Pull and redeploy** (tick *Re-pull image and redeploy* / rebuild).

### Option B: use the prebuilt image

Every push to `main` builds `ghcr.io/cespartero/potluckmanager:latest` (amd64 and arm64) through GitHub Actions. After the first build, make the package public under the repository's **Packages** settings (or add a GHCR registry with a token in Portainer). Then use **Stacks → Add stack → Web editor** with:

```yaml
services:
  potluck:
    image: ghcr.io/cespartero/potluckmanager:latest
    restart: unless-stopped
    ports:
      - "8080:3000"
    environment:
      PUBLIC_URL: "https://potluck.example.com"   # address used in share links
      CREATE_CODE: ""   # optional
    volumes:
      - potluck-data:/data

volumes:
  potluck-data:
```

### Behind a reverse proxy

Point your proxy (Nginx Proxy Manager, Traefik, Caddy…) at the container's port 3000 and set `PUBLIC_URL` to the public address, so share links point there even when you manage the potluck from your home network. HTTPS is recommended so the Copy buttons work on phones.

## Security

- Every visitor address is rate limited: 300 reads and 60 changes a minute, 10 new potlucks an hour, and 5 wrong create codes per 15 minutes.
- Pages and the API send a strict content security policy and other security headers. Fonts are served by the app itself, so visitors' browsers don't contact any third party.
- Anyone with a guest link can add dishes under any name, so share it only with the people you're inviting. Anyone with the host link can manage the potluck.
- If you use Cloudflare Tunnel on the same Docker network, you can remove the `ports:` line from the stack so the app is only reachable through Cloudflare.

## Data and backups

Everything lives in `/data/potluck.db` inside the named volume `potluck-data`. To back it up, copy that file while the app is stopped, or use `sqlite3 potluck.db ".backup backup.db"` while it runs.

## Running without Docker

Needs Node.js 22.13 or newer.

```sh
npm start          # http://localhost:3000, data in ./data
npm test           # API tests
```

Environment variables: `PORT` (default 3000), `DATA_DIR` (default `./data`), `PUBLIC_URL` (optional, address used in share links), `CREATE_CODE` (optional), `TRUST_PROXY` (default `1`).

## How the links work

- **Host link** `…/#e-<id>-<key>`: the key is only ever stored hashed on the server. Anyone with this link can manage the potluck, so keep it private. The browser that created the potluck remembers it.
- **Guest link** `…/#g-<id>`: guests type a first name; their browser keeps a random token that marks the dishes they added as theirs. Clearing browser data or switching phones means they can't edit those dishes any more, but the host still can.

Links use the `#` part of the URL, so keys never show up in server or proxy logs.

## API

| Method | Path | Who |
| --- | --- | --- |
| `POST` | `/api/events` | anyone (or with `createCode`) |
| `GET` | `/api/events/:id` | anyone with the id |
| `PUT`, `DELETE` | `/api/events/:id` | host (`X-Host-Key`) |
| `POST` | `/api/events/:id/items` | guest (`X-Guest-Token`) or host |
| `PUT`, `DELETE` | `/api/events/:id/items/:itemId` | the dish's owner or host |
| `GET` | `/api/health` | health check |
