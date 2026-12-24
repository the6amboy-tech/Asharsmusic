(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.AsharasMusicAPI = factory();
})(typeof self !== "undefined" ? self : globalThis, function () {
  // Keep the original deployment as a fallback if it is re-enabled.
  const BASES = ["https://saavn.sumit.co", "https://jiosaavn-api-one-rho.vercel.app"];

  function validResponse(json, path) {
    if (!json || typeof json !== "object" || json.success === false) return false;
    if (path.startsWith("/api/search/")) return Array.isArray(json.data?.results || json.results);
    if (path.startsWith("/api/playlists?")) return Array.isArray(json.data?.songs || json.data?.list || json.songs);
    if (/^\/api\/artists\/[^/?]+\/songs\?/.test(path)) return Array.isArray(json.data?.songs);
    return true;
  }

  function createClient({
    bases = BASES, fetchImpl = (...args) => fetch(...args),
    timeoutMs = 8000, delays = [0, 700, 2100],
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = () => Date.now(),
  } = {}) {
    let preferred = bases[0];
    const unavailableUntil = new Map();

    async function fetchJSON(path) {
      let lastError = new Error("Music service is temporarily unavailable");
      // One attempt per available host before retrying, so a failed deployment
      // cannot consume every retry while another host is healthy.
      for (let attempt = 0; attempt < delays.length; attempt++) {
        const available = [preferred, ...bases.filter((base) => base !== preferred)]
          .filter((base) => (unavailableUntil.get(base) || 0) <= now());
        if (!available.length) break;
        if (delays[attempt]) await wait(delays[attempt] + Math.random() * 300);

        for (const base of available) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const response = await fetchImpl(base + path, { signal: controller.signal });
            if (!response.ok) {
              const error = new Error(`Music API responded with ${response.status}`);
              error.status = response.status;
              throw error;
            }
            // Keep the timeout active while reading and parsing the body too.
            const json = await response.json();
            if (!validResponse(json, path)) throw new Error("Music API returned an invalid response");
            preferred = base;
            unavailableUntil.delete(base);
            return json;
          } catch (error) {
            // Invalid queries are not an outage and should not be retried.
            if (error.status === 400 || error.status === 422) throw error;
            lastError = error;
            // Disabled, missing or restricted deployments need time to recover.
            // This state is in memory; no user's library or settings are changed.
            if ([401, 402, 403, 404, 410].includes(error.status)) {
              unavailableUntil.set(base, now() + 10 * 60 * 1000);
            } else if (attempt === delays.length - 1) {
              unavailableUntil.set(base, now() + 30 * 1000);
            }
          } finally {
            clearTimeout(timer);
          }
        }
      }
      throw lastError;
    }

    return { fetchJSON };
  }

  return { createClient };
});
