import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const runSearchCode = source.slice(source.indexOf("async function runSearch("), source.indexOf("// Trending —"));
function setup(lookup) {
  const rendered = [];
  const note = { textContent: "", children: [], append(...children) { this.children.push(...children); } };
  const context = vm.createContext({
    el: { listTitle: {}, results: { innerHTML: "", querySelector: () => note, appendChild: () => {} } },
    showView: () => {}, findSearchSongs: lookup, searchSongs: lookup,
    diversifySongs: (songs) => songs,
    renderList: (songs, title) => rendered.push({ songs, title }),
    document: { createElement: (tag) => ({ tag, addEventListener: () => {}, appendChild: () => {} }) },
    console: { error: () => {} },
  });
  vm.runInContext(`let searchRequestSeq = 0, lastQuery = ""; ${runSearchCode}`, context);
  return { run: context.runSearch, rendered, note };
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
test("missing catalog matches offer an encoded external Spotify search", async () => {
  const app = setup(async () => []);
  await app.run("Missing Song & Artist", "Results");
  assert.equal(app.rendered[0].songs.length, 0);
  const link = app.note.children.find((child) => child?.tag === "a");
  assert.equal(link.href, "https://open.spotify.com/search/Missing%20Song%20%26%20Artist");
  assert.equal(link.rel, "noopener noreferrer");
});
