(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory(require("./search-engine.js"));
  else root.AsharasCatalog = factory(root.AsharasSearch);
})(typeof self !== "undefined" ? self : globalThis, function (engine) {
  const PREFIX = "ashc:catalog:v1:";
  const THROTTLE = "ashc:catalog:throttle";
  const TTL = 24 * 60 * 60 * 1000;
  const abortError = () => Object.assign(new Error("Search cancelled"), { name: "AbortError" });

  function normalizeTrack(track) {
    if (!track || track.kind !== "song" || !Number.isSafeInteger(track.trackId) || track.trackId <= 0 || !track.trackName || !track.artistName) return null;
    // Catalog data never becomes player audio or a saved playlist entry.
    // Do not retain outbound links, preview URLs, artwork or media payloads.
    return {
      id: `apple:${track.trackId}`, title: String(track.trackName), artist: String(track.artistName),
      album: String(track.collectionName || ""), duration: Math.round((Number(track.trackTimeMillis) || 0) / 1000),
    };
  }

  function sameRecording(catalog, song) {
    const title = (value) => engine.titleKey(value).replace(/\s/g, "");
    if (title(catalog.title) !== title(song.title)) return false;
    if (catalog.duration && song.duration && Math.abs(catalog.duration - song.duration) > 5) return false;
    const artists = (value) => String(value || "").split(/[,;&]|\bfeat(?:uring)?\.?\s|\swith\s/i).map(engine.normalize).filter(Boolean);
    const left = artists(catalog.artist), right = artists(song.artist);
    const common = left.filter((name) => right.some((other) => engine.similarity(name, other) >= 0.94));
    return common.length >= Math.min(2, left.length, right.length) && common.length > 0;
  }

  function artistIntent(rows, query) {
    const words = engine.normalize(query).split(" ");
    for (const row of rows) {
      const title = engine.titleKey(row.title).replace(/\s/g, "");
      for (let i = 1; i < words.length; i++) {
        for (const [titlePart, artistPart] of [[words.slice(0, i), words.slice(i)], [words.slice(i), words.slice(0, i)]]) {
          if (titlePart.join("") === title && engine.artistMatch(artistPart.join(" "), row.artist) >= 0.99) return artistPart.join(" ");
        }
      }
    }
    return "";
  }

  function rankPlayable(songs, catalog, query, options = {}) {
    const requestedArtist = options.songId ? "" : artistIntent(catalog, query);
    const candidates = requestedArtist ? songs.filter((song) => engine.artistMatch(requestedArtist, song.artist) >= 0.99) : songs;
    return engine.rankSongs(candidates, query, options).map((song, index) => {
      const match = catalog.findIndex((track) => sameRecording(track, song));
      return { song, index, score: engine.scoreSong(song, query, options) + (match < 0 ? 0 : 200 / (match + 1)) };
    }).sort((a, b) => b.score - a.score || a.index - b.index).map(({ song }) => song);
  }

  function rankCatalog(rows, query, options = {}) {
    const order = new Map(rows.map((row, index) => [row.id, index]));
    const requestedArtist = artistIntent(rows, query);
    const candidates = requestedArtist ? rows.filter((row) => engine.artistMatch(requestedArtist, row.artist) >= 0.99) : rows;
    return engine.rankSongs(candidates, query, { ...options, scoreAdjustment: (row) => 60 / (1 + order.get(row.id)) });
  }

  function targetRecording(catalog, query, options = {}) {
    if (!catalog.length || options.mode === "artist" || options.language || options.songId) return null;
    const first = catalog[0];
    const compact = (value) => engine.normalize(value).replace(/\s/g, "");
    return (compact(engine.titleKey(first.title)) === compact(query) || artistIntent([first], query)) ? first : null;
  }

  async function resolvePlayable(songs, catalog, query, { lookup, signal, ...options } = {}) {
    const ranked = rankPlayable(songs.filter((song) => song.streamUrl), catalog, query, options);
    const target = targetRecording(catalog, query, options);
    if (!target) return ranked;
    const matching = ranked.filter((song) => sameRecording(target, song));
    if (matching.length || !lookup) return matching;
    if (signal?.aborted) throw abortError();
    const title = engine.titleKey(target.title);
    const attempted = new Set([engine.normalize(query)]);
    const queries = [`${title} ${target.artist}`, title].filter((text) => {
      const key = engine.normalize(text);
      if (attempted.has(key)) return false;
      attempted.add(key);
      return true;
    });
    // Search only the existing player catalog. Never synthesize an audio URL
    // or turn an external metadata entry into a playable song.
    const replies = await Promise.allSettled(queries.map((text) => lookup(text)));
    if (signal?.aborted) throw abortError();
    const candidates = replies.flatMap((reply) => reply.status === "fulfilled" && Array.isArray(reply.value) ? reply.value : [])
      .filter((song) => song.streamUrl && sameRecording(target, song));
    return rankPlayable(candidates, catalog, query, options);
  }

  function pause(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      const done = () => { signal?.removeEventListener("abort", cancel); resolve(); };
      const timer = setTimeout(done, ms);
      const cancel = () => { clearTimeout(timer); reject(abortError()); };
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  function createClient({
    fetchImpl = (...args) => fetch(...args), storage,
    now = () => Date.now(), wait = pause, intervalMs = 3200, timeoutMs = 6500, country = "IN",
    lock = globalThis.navigator?.locks ? (work) => navigator.locks.request("asharas-catalog-search", work) : (work) => work(),
  } = {}) {
    if (storage === undefined) { try { storage = globalThis.localStorage; } catch { storage = null; } }
    let queue = Promise.resolve(), lastStart = 0, blockedUntil = 0;
    const inflight = new Map(), memory = new Map();
    const read = (key) => {
      try { return JSON.parse(storage?.getItem(key) || "null"); } catch { return null; }
    };
    const write = (key, value) => { try { storage?.setItem(key, JSON.stringify(value)); } catch {} };
    const cache = (key, data) => {
      const value = { ts: now(), data };
      memory.set(key, value);
      // Evict only disposable catalog caches; never user libraries or settings.
      try {
        const keys = Object.keys(storage || {}).filter((item) => item.startsWith(PREFIX));
        keys.sort((a, b) => (read(a)?.ts || 0) - (read(b)?.ts || 0));
        for (const old of keys.slice(0, Math.max(0, keys.length - 39))) storage.removeItem(old);
      } catch {}
      write(key, value);
    };

    function search(query, { mode = "song", signal } = {}) {
      query = String(query || "").trim().slice(0, 200);
      if (query.length < 2 || signal?.aborted) return Promise.resolve([]);
      const key = PREFIX + `${country}:${mode}:${query.toLowerCase()}`;
      const cached = memory.get(key) || read(key);
      if (Array.isArray(cached?.data) && now() - cached.ts < TTL) return Promise.resolve(cached.data);
      const existing = inflight.get(key);
      if (existing && !existing.signal?.aborted) return existing.promise;

      const work = () => lock(async () => {
        if (signal?.aborted) throw abortError();
        const shared = read(THROTTLE)?.data || {};
        blockedUntil = Math.max(blockedUntil, Number(shared.blockedUntil) || 0);
        if (blockedUntil > now()) throw new Error("Catalog search is temporarily rate limited");
        const next = Math.max(lastStart, Number(shared.lastStart) || 0) + intervalMs;
        if (next > now()) await wait(Math.min(intervalMs, next - now()), signal);
        if (signal?.aborted) throw abortError();
        lastStart = now();
        write(THROTTLE, { ts: now(), data: { lastStart, blockedUntil } });
        const params = new URLSearchParams({ term: query, media: "music", entity: "song", country, limit: "25" });
        if (mode === "artist") params.set("attribute", "artistTerm");
        const controller = new AbortController();
        const cancel = () => controller.abort();
        signal?.addEventListener("abort", cancel, { once: true });
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetchImpl(`https://itunes.apple.com/search?${params}`, { signal: controller.signal });
          if (!response.ok) {
            if (response.status === 429 || response.status === 503) {
              const retry = Number(response.headers?.get("Retry-After"));
              blockedUntil = now() + Math.max(60000, Math.min(300000, Number.isFinite(retry) ? retry * 1000 : 60000));
              write(THROTTLE, { ts: now(), data: { lastStart, blockedUntil } });
            }
            throw new Error(`Catalog responded with ${response.status}`);
          }
          const json = await response.json();
          if (!Array.isArray(json.results)) throw new Error("Catalog returned an invalid response");
          const rows = json.results.map(normalizeTrack).filter(Boolean);
          const ranked = rankCatalog(rows, query, { mode });
          cache(key, ranked);
          return ranked;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
        }
      });
      const entry = { signal };
      entry.promise = queue.then(work, work).catch((error) => {
        if (error.name !== "AbortError" && Array.isArray(cached?.data)) return cached.data;
        throw error;
      }).finally(() => { if (inflight.get(key) === entry) inflight.delete(key); });
      queue = entry.promise.catch(() => {});
      inflight.set(key, entry);
      return entry.promise;
    }
    return { search };
  }

  return { createClient, normalizeTrack, sameRecording, rankPlayable, rankCatalog, targetRecording, resolvePlayable };
});
