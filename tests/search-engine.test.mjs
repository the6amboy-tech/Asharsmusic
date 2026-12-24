import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
const { normalize, similarity, rankSongs, looksLikeArtist } = createRequire(import.meta.url)("../search-engine.js");
const song = (id, title, artist = "Fixture Singer", extra = {}) => ({ id, title, artist, album: "", ...extra });

test("exact recordings lead remixes and unrelated popular tracks", () => {
  const rows = [song("remix", "Kesariya (Dance Mix)", "Fixture Singer", { playCount: 900000000 }), song("unrelated", "Other Song", "Other Artist", { playCount: 1000000000 }), song("original", "Kesariya", "Fixture Singer", { playCount: 10000 }), song("lofi", "Kesariya (Lofi Flip)")];
  const ranked = rankSongs(rows, "kesariya");
  assert.equal(ranked[0].id, "original");
  assert.ok(!ranked.some((row) => row.id === "unrelated"));
});

test("spacing differences do not bury the popular original", () => {
  const rows = [song("different", "Butta Bomma", "Different Singer", { playCount: 1300 }), song("original", "Buttabomma", "Armaan Malik", { playCount: 96000000 })];
  assert.equal(rankSongs(rows, "Butta Bomma")[0].id, "original");
});

test("combined title and artist queries exclude same-title covers by other artists", () => {
  const rows = [song("cover", "Shape of You", "Cover Singer", { playCount: 1000000 }), song("karaoke", "Shape of You (Originally Perfomed By Ed Sheeran) (Instrumental Karaoke Version)", "Karaoke Singer"), song("original", "Shape of You", "Ed Sheeran", { playCount: 1000 })];
  assert.deepEqual(rankSongs(rows, "Shape of You Ed Sheeran").map((row) => row.id), ["original"]);
  assert.deepEqual(rankSongs([rows[0]], "Shape of You Ed Sheeran"), []);
});

test("small misspellings, transpositions and incomplete titles still match", () => {
  const rows = [song("unrelated", "Be Happy"), song("wanted", "Kesariya")];
  for (const query of ["kesria", "kesariya", "kesaryia", "kesari"]) assert.equal(rankSongs(rows, query)[0]?.id, "wanted", query);
  assert.ok(similarity("arjit singh", "arijit singh") > 0.8);
});

test("explicit versions keep their requested meaning", () => {
  const rows = [song("original", "Kesariya", "Fixture Singer", { playCount: 200000000 }), song("lofi", "Kesariya (Lofi Flip)")];
  assert.equal(rankSongs(rows, "Kesariya lofi")[0].id, "lofi");
});

test("artist mode matches the credited artist instead of songs named after them", () => {
  const rows = [song("tribute", "Arijit Singh", "Cover Singer"), song("genuine", "Tum Hi Ho", "Mithoon, Arijit Singh")];
  assert.deepEqual(rankSongs(rows, "Arijit Singh", { mode: "artist" }).map((row) => row.id), ["genuine"]);
  assert.equal(looksLikeArtist("Arijit Singh", [rows[1]]), true);
  assert.equal(looksLikeArtist("Arijit Singh", rows), false);
});

test("compilation duplicates merge while different recordings remain available", () => {
  const rows = [song("original", "Tum Hi Ho", "Mithoon, Arijit Singh"), song("compilation", 'Tum Hi Ho (From "Aashiqui 2")', "Arijit Singh, Mithoon"), song("cover", "Tum Hi Ho", "Cover Singer"), song("remix", "Tum Hi Ho (Remix)", "Arijit Singh, Mithoon")];
  const ranked = rankSongs(rows, "Tum Hi Ho");
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].id, "original");
  assert.ok(ranked.some((row) => row.id === "cover"));
  assert.ok(ranked.some((row) => row.id === "remix"));
});

test("album matches keep every relevant song instead of imposing a variety cap", () => {
  const rows = Array.from({ length: 12 }, (_, i) => song(`song-${i}`, `Track ${i}`, "Fixture Artist", { album: "Fixture Movie" }));
  assert.equal(rankSongs(rows, "Fixture Movie").length, 12);
});

test("language filters exclude known mismatches", () => {
  const rows = [song("hindi", "Fixture", "Singer", { language: "hindi" }), song("telugu", "Fixture", "Singer", { language: "telugu" })];
  assert.deepEqual(rankSongs(rows, "Fixture", { language: "telugu" }).map((row) => row.id), ["telugu"]);
});

test("text normalization preserves Indian script vowel signs and handles accents and punctuation", () => {
  assert.equal(normalize("Beyoncé"), "beyonce");
  assert.equal(normalize("  Don't   Stop!  "), "dont stop");
  assert.equal(normalize("తెలుగు పాట"), "తెలుగు పాట");
  assert.equal(normalize("தமிழ் பாடல்"), "தமிழ் பாடல்");
  assert.equal(rankSongs([song("tamil", "தமிழ் பாடல்")], "தமிழ் பாடல்")[0].id, "tamil");
});

test("ranking does not mutate saved songs or their original order", () => {
  const rows = [song("cover", "Fixture Remix"), song("original", "Fixture")];
  const before = JSON.stringify(rows);
  rankSongs(rows, "Fixture");
  assert.equal(JSON.stringify(rows), before);
});
