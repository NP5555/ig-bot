# Khwab Gallery — MOTION.md

Read this before touching `src/hfReel.js` or any code-generated scene.

## Canvas and structure

- 1080 x 1920, 30 s total, five acts of 6 s each, Reels safe zone.
- All copy lives between y 360 and y 1420; keep clear of the right 120 px and
  the bottom 500 px. Artwork may bleed to the edges, text may not.
- Act 5 is always the end card: series name, `Follow for tomorrow's story.`,
  `@khwabgallery.pk`. The spoken CTA must finish before 30 s.

## Colour

| Role | Value |
|---|---|
| Ground | `#0a1416` |
| Ink | `#f4ecdc` |
| Accent (gold) | `#e3a83b` |
| Soft (teal) | `#7fa6a0` |
| Scrim | `rgba(10,20,22,…)` gradient to solid `#0a1416` at the bottom |

`PALETTE_SETS` in `src/hfReel.js` holds the six approved accent/soft pairs,
chosen by `topic.id % 6`. Do not introduce colours outside that list.

## Type

- Headlines: Montserrat 900, uppercase, auto-fitted to at most two lines
  (`wrapKey`), never clipped, minimum 34 px.
- Captions: Inter, clause-aware splitting (`splitCaption`), large enough to read
  with the sound off, on the dark scrim.
- Labels and footers: Inter 700, letter-spaced, muted ink.

## Motion rules

1. **One clock.** GSAP timelines are created `paused: true` and registered in
   `window.__timelines`; HyperFrames drives the time. No `setTimeout`, no
   free-running CSS animation, no unseeded randomness — scene layouts come from
   `scenePrng(topic.id * 977 + act * 131)`.
2. **Draw, don't fade.** Every act has an element changing state: an orbit
   drawing itself, a year counting up, a hexagon rotating, rings expanding,
   strokes revealing via `stroke-dashoffset`. A cross-fade of stills is a
   rejected draft.
3. **Stagger by a beat.** Stars, nodes, particles and words enter with
   `stagger`, never all at once.
4. **Holds stay alive.** After the entrance (roughly 0–2 s of an act) something
   small keeps moving until the cut: satellite drift, comet pass, pulse sweep,
   slow lattice pan, ring breathing.
5. **Artwork never fights the copy.** Scenes are masked out below ~60% height
   and the scrim owns the lower third.
6. **Transitions are short.** One 0.25 s flash per act, nothing longer.

## Sound

- Voice first: local Piper `en_US-ryan-high`, one line per act, sequentially
  placed, no overlap, long lines sped up to at most 1.6x.
- Music is a local file (`Far and Away`, Tryad, CC BY-SA 2.5, Jamendo), ducked
  to 0.22 under speech. Credit stays in the caption.

## Export

- HyperFrames render → MP4, 1080 x 1920, H.264, `yuv420p`, limited range, bt709,
  `+faststart`, with the mixed voice + music track.
- Silent reels are never queued (only an explicit `--allow-silent` overrides).
- Verify with `ffprobe` and by looking at extracted frames from the hook, a
  middle act and the end card before anything is queued or posted.
