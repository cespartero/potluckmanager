"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 3998, BASE = `http://127.0.0.1:${PORT}`;
let proc, dir;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "potluck-sec-"));
  proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(__dirname, "..", "server.js")],
    { env: { ...process.env, PORT, DATA_DIR: dir, CREATE_CODE: "letmein-long-code", PUBLIC_URL: "http://potluck.example.com" }, stdio: "inherit" });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + "/api/health")).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error("server did not start");
});
after(() => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

const create = (code, ip) => fetch(BASE + "/api/events", {
  method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": ip },
  body: JSON.stringify({ title: "T", date: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10), cats: [{ name: "Mains", want: 1 }], createCode: code }),
});

test("create code guesses are limited per visitor", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await create("guess" + i, "198.51.100.1")).status, 403);
  // Locked out now, even with the right code
  assert.equal((await create("letmein-long-code", "198.51.100.1")).status, 429);
  // Someone else is unaffected
  assert.equal((await create("letmein-long-code", "198.51.100.2")).status, 201);
});

test("creating potlucks is limited per visitor", async () => {
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await create("letmein-long-code", "198.51.100.3")).status);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(201));
  assert.equal(codes[10], 429);
});

test("security headers on pages and API, fonts served locally", async () => {
  for (const url of ["/", "/api/health", "/api/events/nope"]) {
    const r = await fetch(BASE + url);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff", url);
    assert.equal(r.headers.get("referrer-policy"), "no-referrer", url);
    assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/, url);
  }
  const html = await (await fetch(BASE + "/")).text();
  assert.doesNotMatch(html, /googleapis|gstatic/);
  const f = await fetch(BASE + "/fonts/outfit-latin.woff2");
  assert.equal(f.status, 200);
  assert.equal(f.headers.get("content-type"), "font/woff2");
});

test("share links are never downgraded to http", async () => {
  const cfg = await (await fetch(BASE + "/api/config")).json();
  assert.equal(cfg.publicUrl, "https://potluck.example.com");
});
