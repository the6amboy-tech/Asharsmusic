import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const runSearchCode = source.slice(source.indexOf("async function runSearch("), source.indexOf("// Trending —"));
function setup(lookup, catalogLookup = async () => []) {
  const rendered = [];
  const created = [];
  const note = { textContent: "", children: [], append(...children) { this.children.push(...children); } };
  const context = vm.createContext({
    el: { listTitle: {}, results: { innerHTML: "", querySelector: () => note, appendChild: () => {} } },
    showView: () => {}, findSearchSongs: lookup, searchSongs: lookup,
    diversifySongs: (songs) => songs,
    renderList: (songs, title) => rendered.push({ songs, title }),
    document: { createElement: (tag) => { const element = { tag, addEventListener: () => {}, appendChild: () => {} }; created.push(element); return element; } },
    console: { error: () => {} },
    AbortController,
    catalogAPI: { search: catalogLookup },
    window: { AsharasCatalog: { resolvePlayable: async (songs) => songs } },
  });
  vm.runInContext(`let searchRequestSeq = 0, lastQuery = "", catalogController = null; ${runSearchCode}`, context);
  return { run: context.runSearch, rendered, created, note };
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
test("unavailable recordings stay inside Asharas with no external handoff", async () => {
  const app = setup(async () => []);
  await app.run("Missing Song & Artist", "Results");
  assert.equal(app.rendered[0].songs.length, 0);
  assert.match(app.note.textContent, /isn’t available in Asharas/);
  assert.equal(app.created.filter((element) => element.tag === "a").length, 0);
});

test("catalog lookup failure does not hide existing playable results", async () => {
  const app = setup(async () => [{ id: "playable" }], async () => { throw new Error("rate limited"); });
  const songs = await app.run("song", "Song");
  assert.equal(songs[0].id, "playable");
  assert.equal(app.rendered[0].songs[0].id, "playable");
});

test("a player API failure cannot turn external metadata into a playable song", async () => {
  const app = setup(async () => { throw new Error("offline"); }, async () => [{ id: "apple:1", title: "Original" }]);
  const songs = await app.run("Original", "Results");
  assert.equal(songs.length, 0);
  assert.equal(app.rendered.length, 0);
  assert.equal(app.created.filter((element) => element.tag === "a").length, 0);
});

test("late catalog results cannot replace a newer search", async () => {
  const old = deferred();
  const app = setup(async () => [], (query) => query === "old" ? old.promise : Promise.resolve([{ id: "apple:new" }]));
  const pending = app.run("old", "Old");
  await app.run("new", "New");
  const count = app.rendered.length;
  old.resolve([{ id: "apple:old" }]);
  await pending;
  assert.equal(app.rendered.length, count);
});
