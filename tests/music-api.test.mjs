import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const { createClient } = createRequire(import.meta.url)("../music-api.js");
const searchEngine = createRequire(import.meta.url)("../search-engine.js");
const bases = ["https://primary.example", "https://fallback.example"];
const path = "/api/search/songs?query=test&limit=1";
const payload = { success: true, data: { results: [] } };
const ok = (body = payload) => ({ ok: true, json: async () => body });
const failed = (status) => ({ ok: false, status });
const client = (fetchImpl, extra = {}) => createClient({ bases, fetchImpl, wait: async () => {}, ...extra });

test("a disabled deployment fails over immediately and the healthy host stays preferred", async () => {
  const calls = [];
  const api = client(async (url) => {
    calls.push(url);
    return url.startsWith(bases[0]) ? failed(402) : ok();
  });
  assert.deepEqual(await api.fetchJSON(path), payload);
  await api.fetchJSON("/api/search/artists?query=test");
  assert.deepEqual(calls, [bases[0] + path, bases[1] + path, bases[1] + "/api/search/artists?query=test"]);
});

test("network, rate-limit, server, JSON and response-schema failures use the fallback", async (t) => {
  for (const [name, response] of [
    ["network", () => { throw new TypeError("Failed to fetch"); }],
    ["rate limit", () => failed(429)],
    ["server", () => failed(503)],
    ["invalid JSON", () => ({ ok: true, json: async () => { throw new SyntaxError("HTML returned"); } })],
    ["API failure", () => ok({ success: false, data: { results: [] } })],
    ["missing results", () => ok({ success: true })],
  ]) {
    await t.test(name, async () => {
      const calls = [];
      const api = client(async (url) => {
        calls.push(url);
        return url.startsWith(bases[0]) ? response() : ok();
      });
      assert.deepEqual(await api.fetchJSON(path), payload);
      assert.equal(calls.length, 2);
    });
  }
});

test("valid empty searches do not trigger fallback; invalid queries do not retry", async () => {
  let calls = 0;
  await client(async () => { calls++; return ok(); }).fetchJSON(path);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(client(async () => { calls++; return failed(400); }).fetchJSON(path), /400/);
  assert.equal(calls, 1);
});

test("timeouts cover both the connection and the response body", async (t) => {
  for (const body of [false, true]) {
    await t.test(body ? "stalled response body" : "stalled connection", async () => {
      let aborted = false;
      const api = client(async (url, { signal }) => {
        if (url.startsWith(bases[1])) return ok();
        const stall = () => new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); });
        });
        return body ? { ok: true, json: stall } : stall();
      }, { timeoutMs: 10 });
      assert.deepEqual(await api.fetchJSON(path), payload);
      assert.equal(aborted, true);
    });
  }
});

test("outages have bounded retries and cooldowns expire", async () => {
  let now = 1000;
  const calls = [];
  const api = client(async (url) => { calls.push(url); return failed(503); }, { now: () => now });
  await assert.rejects(api.fetchJSON(path), /503/);
  assert.equal(calls.length, 6);
  await assert.rejects(api.fetchJSON(path));
  assert.equal(calls.length, 6);
  now += 30001;
  await assert.rejects(api.fetchJSON(path), /503/);
  assert.equal(calls.length, 12);
});

test("disabled hosts are skipped until their cooldown expires", async () => {
  let now = 1000;
  let calls = 0;
  const api = client(async () => { calls++; return failed(402); }, { now: () => now });
  await assert.rejects(api.fetchJSON(path), /402/);
  assert.equal(calls, 2);
  await assert.rejects(api.fetchJSON(path));
  assert.equal(calls, 2);
  now += 600001;
  await assert.rejects(api.fetchJSON(path), /402/);
  assert.equal(calls, 4);
});

const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const apiCode = source.slice(source.indexOf("function pickHighestQuality("), source.indexOf("const langPrefix ="))
  + source.slice(source.indexOf("async function searchPlaylistId("), source.indexOf("// Returns real category songs"));
const song = {
  id: "fixture-song", name: "Fixture Song", duration: 120,
  artists: { primary: [{ name: "Fixture Artist" }] }, album: { name: "Fixture Album" },
  image: [], downloadUrl: [{ quality: "320kbps", url: "https://audio.example/fixture.mp3" }],
};
const library = {
  ash_playlists: JSON.stringify([{ id: "existing-playlist", name: "My songs", songs: [{ id: "saved-song", title: "Saved", streamUrl: "https://audio.example/saved.mp3" }] }]),
  ash_favs: JSON.stringify([{ id: "saved-favourite" }]),
  ash_recents: JSON.stringify([{ id: "saved-recent" }]),
  ash_listening_stats_v1: JSON.stringify({ version: 1, totalMs: 123456, sessions: 3 }),
  ash_theme: JSON.stringify("dark"),
  ash_lang: JSON.stringify("Telugu"),
};
function appHarness(fetchJSON, { storageFull = false } = {}) {
  const data = { ...library };
  const storage = new Proxy({
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      if (storageFull) { storageFull = false; throw new Error("QuotaExceededError"); }
      data[key] = value;
    },
    removeItem: (key) => { delete data[key]; },
  }, { ownKeys: () => Object.keys(data), getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }) });
  const context = vm.createContext({
    musicAPI: { fetchJSON }, searchEngine, localStorage: storage, MOBILE_PERF: false, setTimeout,
    document: { createElement: () => ({ set innerHTML(value) { this.value = value; } }) },
  });
  vm.runInContext(apiCode + "\nglobalThis.api = { searchSongs, searchArtists, artistProfile, artistSongs, findSearchSongs, searchPlaylistId, playlistSongs };", context);
  return { api: context.api, data };
}
function assertLibraryPreserved(data) {
  for (const [key, value] of Object.entries(library)) assert.equal(data[key], value, key);
}

test("all app API routes normalize results without rewriting existing device data", async () => {
  const calls = [];
  const { api, data } = appHarness(async (path) => {
    calls.push(path);
    if (path.startsWith("/api/search/artists")) return { data: { results: [{ name: "Fixture Artist", image: [{ quality: "500x500", url: "https://images.example/artist.jpg" }] }] } };
    if (path.startsWith("/api/search/playlists")) return { data: { results: [{ id: "fixture-playlist" }] } };
    if (path.startsWith("/api/playlists?")) return { data: { songs: [song] } };
    return { data: { results: [song] } };
  }, { storageFull: true });
  const songs = await api.searchSongs("Fixture & query", 5);
  assert.equal(songs[0].id, "fixture-song");
  assert.equal(songs[0].artist, "Fixture Artist");
  assert.equal((await api.artistProfile("Fixture Artist")).name, "Fixture Artist");
  assert.equal(await api.searchPlaylistId("Fixture mood"), "fixture-playlist");
  assert.equal((await api.playlistSongs("fixture-playlist"))[0].id, "fixture-song");
  assert.match(calls[0], /query=Fixture%20%26%20query&limit=5/);
  assert.equal(calls.length, 4);
  await api.searchSongs("Fixture & query", 5);
  assert.equal(calls.length, 4, "cached search avoids another request");
  assertLibraryPreserved(data);
});

test("search outage serves the old cache and preserves the saved library", async () => {
  const { api, data } = appHarness(async () => { throw new Error("offline"); });
  const saved = [{ id: "cached-song", title: "Cached", streamUrl: "https://audio.example/cached.mp3" }];
  data["ashc:25:fixture"] = JSON.stringify({ ts: 1, data: saved });
  assert.deepEqual(JSON.parse(JSON.stringify(await api.searchSongs("fixture"))), saved);
  assertLibraryPreserved(data);
});

test("artist search resolves real IDs, keeps credited artists, and deduplicates concurrent requests", async () => {
  const calls = [];
  const { api, data } = appHarness(async (path) => {
    calls.push(path);
    if (path.startsWith("/api/search/artists")) return { data: { results: [{ id: "artist-1", name: "Fixture Artist", image: [] }] } };
    if (path.startsWith("/api/artists/artist-1/songs")) return { data: { songs: [song, { ...song, id: "wrong", artists: { primary: [{ name: "Unrelated Singer" }] } }] } };
    return { data: { results: [song] } };
  });
  // Devices may have portraits cached before artist IDs were introduced.
  data["ashc:artist:fixture artist"] = JSON.stringify({ ts: Date.now(), data: { name: "Fixture Artist", image: "old-image" } });
  const [first, second] = await Promise.all([api.findSearchSongs("Fixture Artist", { mode: "artist" }), api.findSearchSongs("Fixture Artist", { mode: "artist" })]);
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.equal(first[0].artist, "Fixture Artist");
  assert.equal(calls.length, 3);
  assert.ok(calls.some((path) => path.includes("/api/artists/artist-1/songs")));
  assert.ok(calls.some((path) => path.includes("limit=50")));
  assert.ok(!calls.some((path) => path.includes("Artist%20songs")));
  assertLibraryPreserved(data);
});

test("language search uses the other query if one request fails and excludes known mismatches", async () => {
  const { api, data } = appHarness(async (path) => {
    if (!path.includes("query=telugu%20")) throw new Error("temporary search failure");
    return { data: { results: [{ ...song, language: "telugu" }, { ...song, id: "other-language", language: "hindi" }] } };
  });
  const rows = await api.findSearchSongs("Fixture Song", { mode: "language", language: "telugu" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].language, "telugu");
  assertLibraryPreserved(data);
});

test("service worker activation removes only old app shells and keeps other caches", async () => {
  const worker = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const listeners = {};
  const removed = [];
  const context = vm.createContext({
    self: { addEventListener: (name, fn) => { listeners[name] = fn; }, clients: { claim: async () => {} } },
    caches: { keys: async () => ["asharas-v25", "asharas-v26", "asharas-v27", "asharas-v28", "user-downloads", "another-app"], delete: async (key) => removed.push(key) },
  });
  vm.runInContext(worker, context);
  let completion;
  listeners.activate({ waitUntil: (promise) => { completion = promise; } });
  await completion;
  assert.deepEqual(removed, ["asharas-v25", "asharas-v26", "asharas-v27"]);
});
