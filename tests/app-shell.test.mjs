import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const worker = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");

test("the live app shell uses one release version", () => {
  for (const asset of ["style.css", "apple-player.css", "app.js", "motion.js", "manifest.webmanifest"]) {
    assert.match(index, new RegExp(`${asset.replace(".", "\\.")}\\?v=29`));
    assert.match(worker, new RegExp(`${asset.replace(".", "\\.")}\\?v=29`));
  }
  assert.match(worker, /const CACHE = "asharas-v29"/);
  assert.match(worker, /listening-stats\.js\?v=1/);
  assert.match(worker, /music-api\.js\?v=2/);
  assert.match(worker, /search-engine\.js\?v=2/);
  assert.match(worker, /catalog-search\.js\?v=1/);
  assert.match(index, /catalog-search\.js\?v=1/);
  assert.ok(index.indexOf('src="search-engine.js?v=2"') < index.indexOf('src="catalog-search.js?v=1"'));
  assert.ok(index.indexOf('src="catalog-search.js?v=1"') < index.indexOf('src="app.js?v=29"'));
  assert.match(index, /search-engine\.js\?v=2/);
  assert.ok(index.indexOf('src="search-engine.js?v=2"') < index.indexOf('src="app.js?v=29"'));
  assert.ok(index.indexOf('src="music-api.js?v=2"') < index.indexOf('src="app.js?v=29"'));
});

test("mobile startup uses the lean loading path", () => {
  assert.match(index, /classList\.add\("mobile-performance"\)/);
  assert.match(app, /API_MAX_CONCURRENT = MOBILE_PERF \? 2 : 4/);
  assert.match(app, /if \(MOBILE_PERF\) loadLangSectionsLazily\(\)/);
});

test("mobile keeps five primary tabs and exposes stats inside Library", () => {
  const css = readFileSync(new URL("../apple-player.css", import.meta.url), "utf8");
  assert.match(css, /#side-listening,[\s\S]*display: none !important/);
  assert.match(index, /id="mobile-listening">Listening time/);
  assert.match(app, /mobileListening[\s\S]*showView\("stats"\)/);
});

test("web updates wait for active playback to pause", () => {
  assert.match(app, /Update ready — it will apply when playback pauses/);
  assert.match(app, /addEventListener\("pause", reloadWhenSafe, \{ once: true \}\)/);
  assert.match(app, /registration\.update\(\)/);
});
