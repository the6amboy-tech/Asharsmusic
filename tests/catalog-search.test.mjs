import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
const { createClient, normalizeTrack, sameRecording, rankCatalog, rankPlayable } = createRequire(import.meta.url)("../catalog-search.js");
const raw = {
  kind: "song", trackId: 123, trackName: "Fixture Song", artistName: "Fixture Singer", collectionName: "Fixture Album",
  trackTimeMillis: 200000, trackViewUrl: "https://music.apple.com/in/album/fixture/123?i=123",
  previewUrl: "https://audio.example/preview.m4a", artworkUrl100: "https://images.example/art.jpg",
};
const response = (rows = [raw]) => ({ ok: true, json: async () => ({ results: rows }) });
const protectedData = { ash_playlists: '[{"id":"saved-playlist","songs":[{"id":"saved-song"}]}]', ash_favs: '[{"id":"fav"}]', ash_recents: "[]", ash_theme: '"dark"', ash_lang: '"telugu"', ash_listening_stats_v1: '{"totalMs":123456}' };
function storageFixture(extra = {}) {
  const values = { ...protectedData, ...extra };
  const storage = new Proxy({
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => { values[key] = value; },
    removeItem: (key) => { delete values[key]; },
  }, { ownKeys: () => Object.keys(values), getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
  return { storage, values };
}
function clientFixture(fetchImpl, extra = {}) {
  let clock = 10000;
  const store = storageFixture();
  const client = createClient({ fetchImpl, storage: store.storage, now: () => clock, wait: async (ms) => { clock += ms; }, ...extra });
  return { client, ...store, advance: (ms) => { clock += ms; }, now: () => clock };
}
function assertData(values) {
  for (const [key, value] of Object.entries(protectedData)) assert.equal(values[key], value, key);
}

test("catalog entries contain text metadata and store links, with no preview, artwork or player stream", () => {
  const track = normalizeTrack(raw);
  assert.equal(track.id, "apple:123");
  assert.equal(track.duration, 200);
  assert.deepEqual(Object.keys(track).sort(), ["album", "artist", "catalogUrl", "duration", "id", "title"]);
  assert.ok(!JSON.stringify(track).includes("preview"));
  assert.ok(!JSON.stringify(track).includes("art.jpg"));
});

test("invalid results and unsafe outbound links are rejected", () => {
  assert.equal(normalizeTrack(null), null);
  for (const change of [{ kind: "music-video" }, { trackId: 0 }, { trackId: "not-a-number" }, { artistName: "" }, { trackViewUrl: "javascript:alert(1)" }, { trackViewUrl: "https://other.example/song" }]) {
    assert.equal(normalizeTrack({ ...raw, ...change }), null);
  }
});

test("same recording matching requires artist, version and duration agreement", () => {
  const catalog = normalizeTrack(raw);
  assert.equal(sameRecording(catalog, { title: 'Fixture Song (From "Movie")', artist: "Fixture Singer", duration: 202 }), true);
  assert.equal(sameRecording(catalog, { title: "Fixture Song", artist: "Cover Singer", duration: 200 }), false);
  assert.equal(sameRecording(catalog, { title: "Fixture Song (Remix)", artist: "Fixture Singer", duration: 200 }), false);
  assert.equal(sameRecording(catalog, { title: "Fixture Song", artist: "Fixture Singer", duration: 240 }), false);
});

test("catalog relevance preserves the source's original across spacing and film-title suffixes", () => {
  const rows = [{ id: "original", title: 'Buttabomma (From "Movie")', artist: "Armaan Malik & S.S. Thaman", album: "Movie" }, { id: "cover", title: "Butta Bomma", artist: "Other Singer", album: "Butta Bomma - Single" }];
  assert.equal(rankCatalog(rows, "Butta Bomma")[0].id, "original");
});

test("catalog deduplication retains the preferred source edition before sorting other artists", () => {
  const rows = [{ id: "original", title: 'Kesariya (From "Movie")', artist: "Original Singer" }, { id: "other", title: "Kesariya", artist: "Other Singer" }, { id: "compilation", title: "Kesariya", artist: "Original Singer" }];
  const ranked = rankCatalog(rows, "Kesariya");
  assert.equal(ranked[0].id, "original");
  assert.equal(ranked.length, 2);
});

test("title plus artist searches do not accept artist names mentioned only in compilation titles", () => {
  const original = normalizeTrack({ ...raw, trackName: "Shape of You", artistName: "Ed Sheeran" });
  const cover = normalizeTrack({ ...raw, trackId: 124, trackName: "Shape of You", artistName: "Different Singer", collectionName: "Shape of You Ed Sheeran Tribute" });
  assert.deepEqual(rankCatalog([original, cover], "Shape of You Ed Sheeran").map((row) => row.id), ["apple:123"]);
  const playerCover = { ...cover, id: "player-cover", streamUrl: "https://audio.example/cover.mp3" };
  assert.deepEqual(rankPlayable([playerCover], [original], "Shape of You Ed Sheeran"), []);
});

test("verified catalog matches promote the matching playable recording without mutating either source", () => {
  const rows = [{ id: "cover", title: "Fixture Song", artist: "Cover Singer", duration: 200, playCount: 100000 }, { id: "original", title: "Fixture Song", artist: "Fixture Singer", duration: 200 }];
  const catalog = [normalizeTrack(raw)];
  const before = JSON.stringify({ rows, catalog });
  assert.equal(rankPlayable(rows, catalog, "Fixture Song")[0].id, "original");
  assert.equal(JSON.stringify({ rows, catalog }), before);
});

test("simultaneous and repeated searches use one request and preserve saved device data", async () => {
  let calls = 0;
  const x = clientFixture(async () => { calls++; return response(); });
  const [a, b] = await Promise.all([x.client.search("Fixture Song"), x.client.search("Fixture Song")]);
  assert.equal(a[0].id, "apple:123");
  assert.deepEqual(a, b);
  await x.client.search("Fixture Song");
  assert.equal(calls, 1);
  assertData(x.values);
  assert.ok(!JSON.stringify(x.values).includes("preview.m4a"));
});

test("catalog calls are serialized and spaced to stay below the documented request rate", async () => {
  const times = [];
  let x;
  x = clientFixture(async () => { times.push(x.now()); return response(); });
  await Promise.all([x.client.search("Fixture Song"), x.client.search("Fixture Singer"), x.client.search("Fixture Album")]);
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= 3200);
  assert.ok(times[2] - times[1] >= 3200);
});

test("artist searches use an artist-specific query and correctly encode user text", async () => {
  let request;
  const x = clientFixture(async (url) => { request = new URL(url); return response(); });
  await x.client.search("Fixture Singer & Friends", { mode: "artist" });
  assert.equal(request.searchParams.get("term"), "Fixture Singer & Friends");
  assert.equal(request.searchParams.get("attribute"), "artistTerm");
  assert.equal(request.searchParams.get("entity"), "song");
});

test("rate limits stop new requests, persist across clients, and expire", async () => {
  let calls = 0;
  const x = clientFixture(async () => {
    calls++;
    return calls === 1 ? { ok: false, status: 429, headers: { get: () => "90" } } : response();
  });
  await assert.rejects(x.client.search("Fixture Song"), /429/);
  await assert.rejects(x.client.search("Fixture Singer"), /rate limited/);
  const second = createClient({ storage: x.storage, now: x.now, fetchImpl: async () => { calls++; return response(); } });
  await assert.rejects(second.search("Another Query"), /rate limited/);
  assert.equal(calls, 1);
  x.advance(90001);
  await x.client.search("Fixture Song");
  assert.equal(calls, 2);
  assertData(x.values);
});

test("stale metadata survives a catalog outage", async () => {
  const x = clientFixture(async () => response());
  await x.client.search("Fixture Song");
  x.advance(25 * 60 * 60 * 1000);
  const offline = createClient({ storage: x.storage, now: x.now, fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal((await offline.search("Fixture Song"))[0].id, "apple:123");
  assertData(x.values);
});

test("queued obsolete searches are cancelled before fetching", async () => {
  let release;
  let calls = 0;
  const hold = new Promise((resolve) => { release = resolve; });
  const x = clientFixture(async () => { calls++; if (calls === 1) await hold; return response(); });
  const first = x.client.search("Fixture Song");
  const controller = new AbortController();
  const cancelled = x.client.search("Fixture Singer", { signal: controller.signal });
  const rejection = assert.rejects(cancelled, { name: "AbortError" });
  controller.abort();
  release();
  await first;
  await rejection;
  assert.equal(calls, 1);
});

test("timeouts include a stalled response body", async () => {
  const x = clientFixture(async (url, { signal }) => ({ ok: true, json: () => new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("body timed out")), { once: true })) }), { timeoutMs: 10 });
  await assert.rejects(x.client.search("Fixture Song"), /timed out/);
});

test("cache eviction removes only old catalog entries, and storage failures do not break search", async () => {
  const extra = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`ashc:catalog:v1:old-${i}`, JSON.stringify({ ts: i, data: [] })]));
  const store = storageFixture(extra);
  const client = createClient({ storage: store.storage, fetchImpl: async () => response() });
  await client.search("Fixture Song");
  assert.equal(Object.keys(store.values).filter((key) => key.startsWith("ashc:catalog:v1:")).length, 40);
  assertData(store.values);
  const full = createClient({ storage: { getItem: () => null, setItem: () => { throw new Error("full"); } }, fetchImpl: async () => response() });
  assert.equal((await full.search("Fixture Song"))[0].id, "apple:123");
});

test("an invalid response does not poison later requests", async () => {
  let calls = 0;
  const x = clientFixture(async () => ++calls === 1 ? { ok: true, json: async () => ({ error: "unavailable" }) } : response());
  await assert.rejects(x.client.search("Fixture Song"), /invalid/);
  assert.equal((await x.client.search("Fixture Singer"))[0].id, "apple:123");
});
