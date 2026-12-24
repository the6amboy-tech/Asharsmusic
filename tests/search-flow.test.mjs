import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const runSearchCode = source.slice(source.indexOf("async function runSearch("), source.indexOf("// Trending —"));
function setup(lookup, catalogLookup = async () => []) {
  const rendered = [];
  const catalogRendered = [];
  const note = { textContent: "", children: [], append(...children) { this.children.push(...children); } };
  const context = vm.createContext({
    el: { listTitle: {}, results: { innerHTML: "", querySelector: () => note, appendChild: () => {} } },
    showView: () => {}, findSearchSongs: lookup, searchSongs: lookup,
    diversifySongs: (songs) => songs,
    renderList: (songs, title) => rendered.push({ songs, title }),
    document: { createElement: (tag) => ({ tag, addEventListener: () => {}, appendChild: () => {} }) },
    console: { error: () => {} },
    AbortController,
    catalogAPI: { search: catalogLookup },
    window: { AsharasCatalog: { rankPlayable: (songs) => songs } },
    renderCatalogResults: (catalog, songs) => catalogRendered.push({ catalog, songs }),
  });
  vm.runInContext(`let searchRequestSeq = 0, lastQuery = "", catalogController = null; ${runSearchCode}`, context);
  return { run: context.runSearch, rendered, catalogRendered, note };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
test("a slow earlier result cannot replace the latest search", async () => {
  const old = deferred();
  const app = setup((query) => query === "old" ? old.promise : Promise.resolve([{ id: "new" }]));
  const pending = app.run("old", "Old search");
  await app.run("new", "New search");
  old.resolve([{ id: "old" }]);
  await pending;
  assert.equal(app.rendered.length, 1);
  assert.equal(app.rendered[0].title, "New search");
});
test("a late earlier error cannot replace a successful newer result", async () => {
  const old = deferred();
  const app = setup((query) => query === "old" ? old.promise : Promise.resolve([{ id: "new" }]));
  const pending = app.run("old", "Old search");
  await app.run("new", "New search");
  old.reject(new Error("earlier request failed"));
  await pending;
  assert.equal(app.rendered.length, 1);
  assert.equal(app.rendered[0].title, "New search");
});
test("missing catalog matches offer an encoded official music search", async () => {
  const app = setup(async () => []);
  await app.run("Missing Song & Artist", "Results");
  assert.equal(app.rendered[0].songs.length, 0);
  const link = app.note.children.find((child) => child?.tag === "a");
  assert.equal(link.href, "https://music.apple.com/in/search?term=Missing%20Song%20%26%20Artist");
  assert.equal(link.rel, "noopener noreferrer");
});

test("catalog lookup failure does not hide existing playable results", async () => {
  const app = setup(async () => [{ id: "playable" }], async () => { throw new Error("rate limited"); });
  const songs = await app.run("song", "Song");
  assert.equal(songs[0].id, "playable");
  assert.equal(app.rendered[0].songs[0].id, "playable");
});

test("catalog matches still appear when the player catalog fails", async () => {
  const app = setup(async () => { throw new Error("offline"); }, async () => [{ id: "apple:1", title: "Original" }]);
  await app.run("Original", "Results");
  assert.ok(app.catalogRendered.some((entry) => entry.catalog[0]?.id === "apple:1"));
});

test("late catalog results cannot replace a newer search", async () => {
  const old = deferred();
  const app = setup(async () => [], (query) => query === "old" ? old.promise : Promise.resolve([{ id: "apple:new" }]));
  await app.run("old", "Old");
  await app.run("new", "New");
  const count = app.catalogRendered.length;
  old.resolve([{ id: "apple:old" }]);
  await old.promise;
  assert.equal(app.catalogRendered.length, count);
});
