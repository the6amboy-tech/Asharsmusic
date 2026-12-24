(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.AsharasSearch = factory();
})(typeof self !== "undefined" ? self : globalThis, function () {
  function normalize(value) {
    return String(value || "").normalize("NFKD")
      // Remove Latin accents without removing vowel signs from Indian scripts.
      .replace(/([a-z])\p{M}+/giu, "$1").normalize("NFC").toLowerCase()
      .replace(/[’']/g, "").replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim().replace(/\s+/g, " ");
  }
  const titleKey = (title) => normalize(String(title || "").replace(/\s*[([](?:from|originally (?:performed|perfomed) by|in the style of)\s+[^)\]]+[)\]]/gi, ""));
  const compact = (text) => text.replace(/\s/g, "");

  function similarity(a, b) {
    a = compact(normalize(a)).slice(0, 100);
    b = compact(normalize(b)).slice(0, 100);
    if (!a || !b) return 0;
    if (a === b) return 1;
    const rows = [Array.from({ length: b.length + 1 }, (_, i) => i)];
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) {
        row[j] = Math.min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          row[j] = Math.min(row[j], rows[i - 2][j - 2] + 1);
        }
      }
      rows.push(row);
    }
    return 1 - rows[a.length][b.length] / Math.max(a.length, b.length);
  }

  function coverage(query, text) {
    const needles = normalize(query).split(" ").filter(Boolean);
    const words = normalize(text).split(" ").filter(Boolean);
    if (!needles.length || !words.length) return 0;
    return needles.reduce((sum, needle) => sum + Math.max(0, ...words.map((word) => {
      if (needle === word) return 1;
      if (needle.length >= 3 && word.startsWith(needle)) return 0.9;
      if (needle.length < 4) return 0;
      const score = similarity(needle, word);
      return score >= 0.7 ? score * 0.9 : 0;
    })), 0) / needles.length;
  }

  function artistMatch(query, artist) {
    return Math.max(coverage(query, artist), ...String(artist || "").split(/[,;]/).map((name) => similarity(query, name)));
  }
  const versions = [/\blo\s?fi\b/, /\bremix\b/, /\bcover\b/, /\bkaraoke\b/, /\binstrumental\b/, /\bslowed\b/, /\bsped up\b/, /\bnightcore\b/, /\btribute\b/, /\bacoustic\b/, /\blive\b/, /\bpiano\b/, /\bviolin\b/, /\b8d\b/];

  function scoreSong(song, query, { mode = "song", language = "" } = {}) {
    const q = normalize(query);
    if (!q) return 0;
    const title = titleKey(song.title);
    const artist = normalize(song.artist);
    const album = normalize(song.album);
    const all = coverage(q, `${title} ${artist} ${album}`);
    const titleFit = Math.max(coverage(q, title), similarity(q, title));
    const artistFit = artistMatch(q, song.artist);
    if (language && song.language && normalize(song.language) !== normalize(language)) return -Infinity;
    if (mode === "artist" && artistFit < 0.72) return -Infinity;
    if (mode !== "artist" && all < 0.75 && titleFit < 0.72 && similarity(q, album) < 0.8) return -Infinity;

    let score = mode === "artist" ? artistFit * 1000 : Math.max(
      compact(title) === compact(q) ? 1050 : 0,
      title.startsWith(q + " ") ? 820 : 0,
      all >= 0.99 ? 920 : all * 650,
      titleFit * 750,
      artistFit >= 0.99 ? 940 : artistFit * 650,
      album === q ? 860 : 0,
    );
    const songVersion = normalize(song.title);
    if (versions.some((version) => version.test(songVersion) && !version.test(q))) score -= 180;
    if (normalize(song.title) === q) score += 15;
    if (title !== normalize(song.title)) score -= 8; // Prefer the original album over a compilation duplicate.
    // Popularity breaks close relevance ties; it cannot make an unrelated hit
    // outrank the song/artist actually requested.
    score += Math.min(70, Math.log10(1 + Math.max(0, Number(song.playCount) || 0)) * 8);
    return score;
  }

  function rankSongs(songs, query, options = {}) {
    const ranked = songs.map((song, index) => ({ song, index, score: scoreSong(song, query, options) + (options.scoreAdjustment?.(song, index) || 0) }))
      .filter(({ score }) => Number.isFinite(score))
      .sort((a, b) => b.score - a.score || a.index - b.index);
    const ids = new Set(), recordings = new Set();
    return ranked.filter(({ song }) => {
      const artists = String(song.artist || "").split(/[,;]/).map(normalize).sort().join("|");
      const key = `${titleKey(song.title)}|${artists}`;
      if ((song.id && ids.has(song.id)) || recordings.has(key)) return false;
      if (song.id) ids.add(song.id);
      recordings.add(key);
      return true;
    }).map(({ song }) => song);
  }

  function looksLikeArtist(query, songs) {
    return songs.length > 0
      && !songs.some((song) => compact(titleKey(song.title)) === compact(normalize(query)))
      && songs.filter((song) => artistMatch(query, song.artist) >= 0.99).length >= Math.max(1, Math.ceil(songs.length * 0.6));
  }

  return { normalize, titleKey, similarity, artistMatch, scoreSong, rankSongs, looksLikeArtist };
});
