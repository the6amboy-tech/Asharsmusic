<p align="center">
  <img src="assets/logos/asharas-mark.svg" width="96" height="96" alt="Asharas logo" />
</p>

# Asharas

A responsive, Apple Music-inspired web player with a midnight glass
interface, immersive lyrics, and touch-first motion, powered by a custom
[JioSaavn API](https://saavn.sumit.co). No ads, no logins.

**Live:** https://www.asharas.in

## Features

- **Asharas Pulse** — choose a vibe, language, and energy level to build an
  instant personal mix, then play, browse, or share it as a reproducible link
- **Adaptive ambient motion** — quiet cursor light, depth, and reveal effects
  that automatically switch off for reduced-motion or data-saver preferences
- **Song search** via `GET /api/search/songs?query=…` with animated glass
  result cards (artwork, title, artist, album, duration)
- **Mood grid** — Hip Hop, Chill, Party, Workout, Romance, Focus, Trending,
  Sad — combined with language-aware discovery (Telugu, Hindi, English, Tamil,
  Kannada, Malayalam, Punjabi)
- **HTML5 audio playback** picking the highest-quality stream from each
  song's `downloadUrl` array (320kbps preferred; handles `url`/`link` and
  `artists.primary`/`primaryArtists` API variants)
- **Full player bar**: play/pause, next/previous, shuffle, repeat
  (off/all/one), favorite, download, seek, volume, media-session
  (lock-screen keys), and keyboard shortcuts (Space, N, P, ←/→)
- **Multi-layer search** — Song / Artist / Language filter pills and a live
  "recommended searches" dropdown that updates as you type; the top-right
  language-aware defaults keep moods, trending and search relevant across the app
- **Queue management** — add-to-queue on every track (rows, trending,
  language rows, recently played) plus a dedicated Queue view
- **Favorites & playlists** stored in localStorage, with add-to-playlist from
  any song row
- **Recently Played** rail and a famous-hits **Trending Now** selection,
  plus language-specific home rows
- **Real Listen Together** — the host generates a 4-digit code, friends
  join by code or invite link (`?session=CODE`), and playback stays synced
  across devices over MQTT; the host can transfer the crown to any listener
- **Apple Music-inspired UI** — a dark desktop library sidebar, restrained
  translucent navigation materials, precise system typography, and an
  artwork-driven immersive player with large synced lyrics
- **iPhone-style mobile layout** — five-tab navigation, a compact mini-player,
  full-screen Now Playing, 44px touch targets, and safe-area support

## Running locally

Static site, no build step:

```bash
python3 -m http.server 8000
# visit http://localhost:8000
```

## Files

| File | Purpose |
|------|---------|
| `index.html` | App shell, library views, player, lyrics, and dialogs |
| `style.css` | Base components and motion primitives |
| `apple-player.css` | Adaptive midnight-glass desktop/mobile presentation layer |
| `app.js` | API calls, views, queue/shuffle/repeat, favorites, playlists |
| `music-api.js` | API endpoint failover, response validation, timeouts, and retries |
| `search-engine.js` | Unicode-aware title/artist matching, relevance ranking, and recording deduplication |
| `.github/workflows/deploy-pages.yml` | Auto-deploy to GitHub Pages on push |

## API availability and safe updates

The primary API is `https://saavn.sumit.co`, the public endpoint listed by the
upstream API project. The original Vercel deployment is retained as a fallback
if it is re-enabled. These are external services, so availability is not
guaranteed. The client retries temporary errors and skips disabled deployments
for ten minutes. Existing search caches remain available during an outage.

Favorites, playlists, history, listening statistics, and settings stay in their
existing localStorage keys on `https://www.asharas.in`. Do not change the domain,
manifest identity, Android package/signing identity, or clear browser storage
when releasing an API fix. Users only need to reopen their installed app; they
should not uninstall it or clear its data. Service worker updates replace only
versioned Asharas app-shell caches and wait for playback to pause before reload.

Run regression checks with `node --test tests/*.test.mjs`.

## Search accuracy

Interactive search ranks up to 50 catalog candidates by title, artist, and album
match, with spacing/typo tolerance and popularity as a relevance tie-breaker.
Unrequested remixes and instrumental versions are demoted. Artist searches
resolve catalog artist IDs and include their songs; language searches filter
known language mismatches. Album variety limits apply only to discovery mixes,
not text searches. Selecting a song suggestion opens that exact recording.
Late responses cannot overwrite a newer query or library view.

Results remain limited to the current provider's catalog. Some originals are
not available there; search cannot recover missing catalog entries. Empty
results offer a link to search Spotify directly. This is an external link,
not a Spotify API integration or an audio source.

Spotify Web API integration requires the owner's developer app credentials.
Client secrets must stay on a backend, never in this static site or repository.
Spotify's public-product access also requires its Business approval; see
[access tiers](https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers)
and [authentication setup](https://developer.spotify.com/personal/documentation/web-api/tutorials/getting-started).
No shared API keys or unofficial Spotify stream endpoints are used.
