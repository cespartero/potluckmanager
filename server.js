// Potluck organiser: a tiny web server with a SQLite file for storage.
// No npm dependencies: uses Node's built-in http, crypto and sqlite modules.
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const CREATE_CODE = process.env.CREATE_CODE || ""; // optional: required to create a potluck
// optional: the address people use to reach the site, e.g. https://potluck.example.com
// Share links are built from it; without it they use whatever address the host opened the site on.
let PUBLIC_URL = (process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
if (PUBLIC_URL && !/^https?:\/\//i.test(PUBLIC_URL)) {
  console.warn(`PUBLIC_URL has no http:// or https://, assuming https://${PUBLIC_URL}`);
  PUBLIC_URL = "https://" + PUBLIC_URL;
}
// Share links carry the private host key, so never hand out http:// links for a
// public host even if PUBLIC_URL was configured that way. Localhost stays as-is.
if (/^http:\/\/(?!localhost(?::|\/|$)|127\.0\.0\.1(?::|\/|$))/i.test(PUBLIC_URL)) {
  console.warn(`PUBLIC_URL is http://, upgrading share links to https://`);
  PUBLIC_URL = "https://" + PUBLIC_URL.slice("http://".length);
}
const PUBLIC_DIR = path.join(__dirname, "public");
// Read the visitor's address from CF-Connecting-IP / X-Forwarded-For (set by Cloudflare or a reverse proxy).
// Set TRUST_PROXY=0 if the app is reachable directly from the internet with no proxy in front.
const TRUST_PROXY = !/^(0|false|no)$/i.test(process.env.TRUST_PROXY || "1");

const TAGS = ["Vegetarian", "Vegan", "Gluten-free", "Dairy-free", "Contains nuts"];
const MAX_CATS = 30, MAX_ITEMS = 300, MAX_REQS = 100;

/* ---------- database ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, "potluck.db"));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    host_key_hash TEXT NOT NULL,
    title TEXT NOT NULL,
    date TEXT NOT NULL DEFAULT '',
    time TEXT NOT NULL DEFAULT '',
    place TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    guest_cats INTEGER NOT NULL DEFAULT 1,
    cats TEXT NOT NULL DEFAULT '[]',
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    cat TEXT NOT NULL,
    dish TEXT NOT NULL,
    who TEXT NOT NULL,
    serves INTEGER,
    note TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    owner_hash TEXT NOT NULL,
    created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS items_event ON items(event_id, created);
  CREATE TABLE IF NOT EXISTS requests (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    dish TEXT NOT NULL,
    ask TEXT NOT NULL DEFAULT '',
    cat TEXT NOT NULL DEFAULT '',
    by TEXT NOT NULL,
    owner_hash TEXT NOT NULL,
    item_id TEXT,
    created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS requests_event ON requests(event_id, created);
  CREATE TABLE IF NOT EXISTS request_votes (
    request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    voter_hash TEXT NOT NULL,
    PRIMARY KEY (request_id, voter_hash)
  );
`);

const q = {
  getEvent: db.prepare("SELECT * FROM events WHERE id = ?"),
  insEvent: db.prepare(`INSERT INTO events (id, host_key_hash, title, date, time, place, notes, guest_cats, cats, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  updEvent: db.prepare(`UPDATE events SET title = ?, date = ?, time = ?, place = ?, notes = ?, guest_cats = ?, cats = ?, updated = ? WHERE id = ?`),
  updCats: db.prepare("UPDATE events SET cats = ?, updated = ? WHERE id = ?"),
  touch: db.prepare("UPDATE events SET updated = ? WHERE id = ?"),
  delEvent: db.prepare("DELETE FROM events WHERE id = ?"),
  items: db.prepare("SELECT * FROM items WHERE event_id = ? ORDER BY created, rowid"),
  countItems: db.prepare("SELECT COUNT(*) AS n FROM items WHERE event_id = ?"),
  getItem: db.prepare("SELECT * FROM items WHERE id = ? AND event_id = ?"),
  insItem: db.prepare(`INSERT INTO items (id, event_id, cat, dish, who, serves, note, tags, owner_hash, created)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  updItem: db.prepare("UPDATE items SET cat = ?, dish = ?, who = ?, serves = ?, note = ?, tags = ? WHERE id = ?"),
  delItem: db.prepare("DELETE FROM items WHERE id = ?"),
  reqs: db.prepare("SELECT * FROM requests WHERE event_id = ? ORDER BY created, rowid"),
  countReqs: db.prepare("SELECT COUNT(*) AS n FROM requests WHERE event_id = ?"),
  getReq: db.prepare("SELECT * FROM requests WHERE id = ? AND event_id = ?"),
  insReq: db.prepare(`INSERT INTO requests (id, event_id, dish, ask, cat, by, owner_hash, item_id, created) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`),
  takeReq: db.prepare("UPDATE requests SET item_id = ? WHERE id = ?"),
  delReq: db.prepare("DELETE FROM requests WHERE id = ?"),
  votes: db.prepare("SELECT v.request_id, v.voter_hash FROM request_votes v JOIN requests r ON r.id = v.request_id WHERE r.event_id = ?"),
  hasVote: db.prepare("SELECT 1 FROM request_votes WHERE request_id = ? AND voter_hash = ?"),
  addVote: db.prepare("INSERT OR IGNORE INTO request_votes (request_id, voter_hash) VALUES (?, ?)"),
  delVote: db.prepare("DELETE FROM request_votes WHERE request_id = ? AND voter_hash = ?"),
};
const tx = fn => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };

/* ---------- helpers ---------- */
const ALPHA = "abcdefghijkmnpqrstuvwxyz23456789";
const rid = n => { let s = ""; for (const x of crypto.randomBytes(n)) s += ALPHA[x % ALPHA.length]; return s; };
const hash = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => new HttpError(400, msg);

const str = (v, max, name, required) => {
  const s = (v == null ? "" : String(v)).trim().slice(0, max);
  if (required && !s) throw bad(`${name} is required`);
  return s;
};
const isDate = s => !s || /^\d{4}-\d{2}-\d{2}$/.test(s);
// Dates are plain YYYY-MM-DD in the host's local time; compare as strings.
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const isPast = date => !!date && date < todayStr();
const isTime = s => !s || /^\d{2}:\d{2}$/.test(s);

function cleanCats(input, existing) {
  if (!Array.isArray(input)) throw bad("Courses are missing");
  const known = new Map((existing || []).map(c => [c.id, c]));
  const seen = new Set();
  const cats = [];
  for (const c of input.slice(0, MAX_CATS)) {
    let id = typeof c.id === "string" && /^\w{1,20}$/.test(c.id) ? c.id : "c" + rid(6);
    if (seen.has(id)) id = "c" + rid(6);
    seen.add(id);
    const cat = { id, name: str(c.name, 40) || "Course", want: Math.max(0, Math.min(20, Math.round(+c.want) || 0)) };
    const by = known.get(id)?.by;
    if (by) cat.by = by;
    cats.push(cat);
  }
  if (!cats.length) throw bad("Pick at least one course");
  return cats;
}

function cleanItem(b) {
  const serves = Math.round(+b.serves) || null;
  return {
    dish: str(b.dish, 80, "Dish", true),
    serves: serves && serves > 0 ? Math.min(serves, 200) : null,
    note: str(b.note, 80),
    tags: Array.isArray(b.tags) ? TAGS.filter(t => b.tags.includes(t)) : [],
  };
}

function loadEvent(id) {
  const e = q.getEvent.get(id);
  if (!e) throw new HttpError(404, "This potluck isn't here");
  e.cats = JSON.parse(e.cats);
  return e;
}
const isHost = (e, req) => { const k = req.headers["x-host-key"]; return !!k && same(hash(k), e.host_key_hash); };
const ownerHash = req => { const t = req.headers["x-guest-token"]; return t && /^[\w-]{8,64}$/.test(t) ? hash("guest:" + t) : null; };

// Who is acting: a guest's device, or the host. Used for ownership and +1 votes.
const actorHash = (req, host) => ownerHash(req) || (host ? "host" : null);

function view(e, req) {
  const host = isHost(e, req);
  const mine = ownerHash(req);
  const actor = actorHash(req, host);
  const votes = q.votes.all(e.id);
  return {
    id: e.id, title: e.title, date: e.date, time: e.time, place: e.place, notes: e.notes,
    guestCats: !!e.guest_cats, cats: e.cats, host, updated: e.updated,
    items: q.items.all(e.id).map(i => ({
      id: i.id, cat: i.cat, dish: i.dish, who: i.who, serves: i.serves || "", note: i.note,
      tags: JSON.parse(i.tags), ts: i.created, mine: !!mine && i.owner_hash === mine,
    })),
    requests: q.reqs.all(e.id).map(r => {
      const v = votes.filter(x => x.request_id === r.id);
      return {
        id: r.id, dish: r.dish, ask: r.ask, cat: r.cat, by: r.by, item: r.item_id, ts: r.created,
        votes: v.length, voted: !!actor && v.some(x => x.voter_hash === actor), mine: !!actor && r.owner_hash === actor,
      };
    }),
  };
}

function requireHost(e, req) { if (!isHost(e, req)) throw new HttpError(403, "Only the host can do that"); }

/* ---------- rate limiting ---------- */
// Simple in-memory fixed windows per visitor address. Enough to stop scripts hammering a small self-hosted app.
const LIMITS = {
  read: { max: 300, ms: 60_000 },          // page polls and loads
  write: { max: 60, ms: 60_000 },          // adding, editing, voting
  create: { max: 10, ms: 60 * 60_000 },    // new potlucks
  badCode: { max: 5, ms: 15 * 60_000 },    // wrong create code guesses
};
const hits = new Map();
function clientIp(req) {
  if (TRUST_PROXY) {
    const cf = req.headers["cf-connecting-ip"];
    if (cf) return String(cf).trim();
    const xff = req.headers["x-forwarded-for"];
    if (xff) return String(xff).split(",")[0].trim();
  }
  return req.socket.remoteAddress || "?";
}
function over(kind, ip) { // counts this hit; true when the visitor is over the limit
  const { max, ms } = LIMITS[kind], k = kind + "|" + ip, now = Date.now();
  let h = hits.get(k);
  if (!h || now - h.start >= ms) { h = { start: now, n: 0 }; hits.set(k, h); }
  h.n++;
  return h.n > max;
}
const blocked = (kind, ip) => { const h = hits.get(kind + "|" + ip); return !!h && Date.now() - h.start < LIMITS[kind].ms && h.n >= LIMITS[kind].max; };
const slowDown = () => new HttpError(429, "Too many tries. Wait a few minutes and try again.");
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (now - h.start >= LIMITS[k.split("|")[0]].ms) hits.delete(k); }, 60_000).unref();

/* ---------- API ---------- */
async function api(req, res, parts) {
  const m = req.method;
  const ip = clientIp(req);
  if (over(m === "GET" || m === "HEAD" ? "read" : "write", ip)) throw slowDown();
  const body = m === "POST" || m === "PUT" ? await readJson(req) : null;

  if (parts[0] === "health" && m === "GET") return send(res, 200, { ok: true });

  if (parts[0] === "config" && m === "GET") return send(res, 200, { createCode: !!CREATE_CODE, publicUrl: PUBLIC_URL });

  if (parts[0] !== "events") throw new HttpError(404, "Not found");

  // POST /api/events
  if (parts.length === 1 && m === "POST") {
    if (CREATE_CODE) {
      if (blocked("badCode", ip)) throw slowDown();
      if (!same(hash(String(body.createCode || "")), hash(CREATE_CODE))) { over("badCode", ip); throw new HttpError(403, "That create code isn't right"); }
    }
    if (over("create", ip)) throw slowDown();
    const id = rid(8), key = rid(20), now = Date.now();
    const title = str(body.title, 80, "Name", true), date = str(body.date, 10), time = str(body.time, 5);
    if (!isDate(date) || !isTime(time)) throw bad("Check the date and time");
    if (isPast(date)) throw bad("That date has already passed. Pick a future date.");
    q.insEvent.run(id, hash(key), title, date, time, str(body.place, 120), str(body.notes, 500),
      body.guestCats === false ? 0 : 1, JSON.stringify(cleanCats(body.cats)), now, now);
    return send(res, 201, { id, key });
  }

  const id = parts[1];
  if (!id || !/^\w{1,32}$/.test(id)) throw new HttpError(404, "Not found");

  // /api/events/:id
  if (parts.length === 2) {
    const e = loadEvent(id);
    if (m === "GET") return send(res, 200, view(e, req));
    requireHost(e, req);
    if (m === "PUT") {
      const title = str(body.title, 80, "Name", true), date = str(body.date, 10), time = str(body.time, 5);
      if (!isDate(date) || !isTime(time)) throw bad("Check the date and time");
      if (isPast(date) && date !== e.date) throw bad("That date has already passed. Pick a future date.");
      const cats = cleanCats(body.cats, e.cats);
      const keep = new Set(cats.map(c => c.id));
      const orphan = e.cats.find(c => !keep.has(c.id) && q.items.all(id).some(i => i.cat === c.id));
      if (orphan) throw bad(`"${orphan.name}" still has dishes. Move or remove them before taking the course off.`);
      q.updEvent.run(title, date, time, str(body.place, 120), str(body.notes, 500), body.guestCats === false ? 0 : 1,
        JSON.stringify(cats), Date.now(), id);
      return send(res, 200, view(loadEvent(id), req));
    }
    if (m === "DELETE") { q.delEvent.run(id); return send(res, 200, { ok: true }); }
  }

  // /api/events/:id/items[/:itemId]
  if (parts[2] === "items" && parts.length <= 4) {
    const e = loadEvent(id);
    const host = isHost(e, req);
    const owner = ownerHash(req);

    // Pick an existing course, or add a new one if the host allows it
    const resolveCat = () => {
      if (body.cat !== "__new") {
        if (!e.cats.some(c => c.id === body.cat)) throw bad("Pick a course");
        return { cat: body.cat, cats: null };
      }
      if (!host && !e.guest_cats) throw new HttpError(403, "The host hasn't turned on guest courses");
      const name = str(body.newCat, 40, "New course name", true);
      const ex = e.cats.find(c => c.name.trim().toLowerCase() === name.toLowerCase());
      if (ex) return { cat: ex.id, cats: null };
      if (e.cats.length >= MAX_CATS) throw bad("This potluck has as many courses as it can hold");
      const nc = { id: "c" + rid(6), name, want: 0, by: str(body.who, 40) || "Host" };
      return { cat: nc.id, cats: [...e.cats, nc] };
    };

    if (parts.length === 3 && m === "POST") {
      if (!host && isPast(e.date)) throw bad("This potluck has already happened, so sign-ups are closed.");
      if (!host && !owner) throw bad("Tell us your name first");
      if (q.countItems.get(id).n >= MAX_ITEMS) throw bad("This potluck is full");
      const it = cleanItem(body);
      const who = str(body.who, 40, "Name", true);
      const itemId = rid(10), now = Date.now();
      const taking = body.request ? q.getReq.get(String(body.request), id) : null;
      tx(() => {
        const { cat, cats } = resolveCat();
        if (cats) q.updCats.run(JSON.stringify(cats), now, id); else q.touch.run(now, id);
        q.insItem.run(itemId, id, cat, it.dish, who, it.serves, it.note, JSON.stringify(it.tags), owner || "host", now);
        if (taking) q.takeReq.run(itemId, taking.id); // "I'll bring it": the request is now covered
      });
      return send(res, 201, view(loadEvent(id), req));
    }

    const item = parts[3] && q.getItem.get(parts[3], id);
    if (!item) throw new HttpError(404, "That dish isn't here any more");
    if (!host && !(owner && item.owner_hash === owner)) throw new HttpError(403, "You can only change your own dishes");

    if (m === "PUT") {
      const it = cleanItem(body);
      const who = host ? str(body.who, 40, "Name", true) : item.who; // guests keep their name
      const now = Date.now();
      tx(() => {
        const { cat, cats } = resolveCat();
        if (cats) q.updCats.run(JSON.stringify(cats), now, id); else q.touch.run(now, id);
        q.updItem.run(cat, it.dish, who, it.serves, it.note, JSON.stringify(it.tags), item.id);
      });
      return send(res, 200, view(loadEvent(id), req));
    }
    if (m === "DELETE") {
      q.delItem.run(item.id); q.touch.run(Date.now(), id);
      return send(res, 200, view(loadEvent(id), req));
    }
  }
  // /api/events/:id/requests[/:reqId[/vote]]  ("Can you bring your famous tiramisu?")
  if (parts[2] === "requests" && parts.length <= 5) {
    const e = loadEvent(id);
    const host = isHost(e, req);
    const actor = actorHash(req, host);
    if (!actor) throw bad("Tell us your name first");

    if (parts.length === 3 && m === "POST") {
      if (q.countReqs.get(id).n >= MAX_REQS) throw bad("This potluck has as many requests as it can hold");
      const cat = e.cats.some(c => c.id === body.cat) ? body.cat : "";
      q.insReq.run(rid(10), id, str(body.dish, 80, "Dish", true), str(body.ask, 40), cat, str(body.by, 40) || "Host", actor, Date.now());
      q.touch.run(Date.now(), id);
      return send(res, 201, view(loadEvent(id), req));
    }

    const r = parts[3] && q.getReq.get(parts[3], id);
    if (!r) throw new HttpError(404, "That request isn't here any more");

    if (parts[4] === "vote" && m === "POST") {
      tx(() => {
        if (q.hasVote.get(r.id, actor)) q.delVote.run(r.id, actor); else q.addVote.run(r.id, actor);
        q.touch.run(Date.now(), id);
      });
      return send(res, 200, view(loadEvent(id), req));
    }
    if (parts.length === 4 && m === "DELETE") {
      if (!host && r.owner_hash !== actor) throw new HttpError(403, "You can only remove your own requests");
      q.delReq.run(r.id); q.touch.run(Date.now(), id);
      return send(res, 200, view(loadEvent(id), req));
    }
  }
  throw new HttpError(405, "Not allowed");
}

/* ---------- http plumbing ---------- */
function send(res, status, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SECURITY });
  res.end(b);
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > 64 * 1024) { reject(new HttpError(413, "Too much data")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); resolve(v && typeof v === "object" ? v : {}); } catch { reject(bad("Bad request")); } });
    req.on("error", reject);
  });
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };
const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": "same-origin",
};

// index.html links app.js and style.css with a content hash (?v=...), so a redeploy
// gives them new URLs and Cloudflare or browser caches can't keep serving the old files.
const ASSET_VER = Object.fromEntries(["app.js", "style.css"].map(f =>
  [f, crypto.createHash("sha256").update(fs.readFileSync(path.join(PUBLIC_DIR, f))).digest("hex").slice(0, 10)]));
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8")
  .replace('href="/style.css"', `href="/style.css?v=${ASSET_VER["style.css"]}"`)
  .replace('src="/app.js"', `src="/app.js?v=${ASSET_VER["app.js"]}"`);

function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { "content-type": "text/plain", ...SECURITY }); return res.end("Not found");
  }
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  if (rel === "/index.html") {
    res.writeHead(200, { "content-type": type, "cache-control": "no-cache", ...SECURITY });
    return res.end(req.method === "HEAD" ? undefined : INDEX_HTML);
  }
  const cache = type.startsWith("text/html") ? "no-cache" : type === "font/woff2" ? "public, max-age=31536000, immutable" : "public, max-age=3600";
  res.writeHead(200, { "content-type": type, "cache-control": cache, ...SECURITY });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const parts = url.pathname.split("/").filter(Boolean);
  try {
    if (parts[0] === "api") return await api(req, res, parts.slice(1));
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Not allowed");
    if (over("read", clientIp(req))) throw slowDown();
    serveStatic(req, res, url.pathname);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: status === 500 ? "Something went wrong" : err.message });
  }
});

server.listen(PORT, () => console.log(`Potluck organiser on http://localhost:${PORT} (data in ${DATA_DIR})${PUBLIC_URL ? `, share links use ${PUBLIC_URL}` : ""}`));
const stop = () => { server.close(); try { db.close(); } catch {} process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
