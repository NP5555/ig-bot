# ig-bot working rules

Automated Instagram Reels pipeline for `@khwabgallery.pk`.
Architecture and operations: `docs/BOT_CONTEXT.md`. Reel spec:
`docs/REELS_PLAYBOOK.md`. Brand and motion system: `brand.md`, `MOTION.md`.

## Always use the two skill packs

Installed in `~/.claude/skills/`, sources in `~/code/social-media-skills` and
`~/code/motion-graphics-skills`. Using them is mandatory, not optional.

| When you touch | Read first |
|---|---|
| Hooks, reel scripts, captions, hashtags, content ideas | `reels-scripting`, `hook-generator`, `content-matrix` (`social-media-skills`) |
| Topic discovery and scoring | `niche-research`, `content-matrix` |
| A draft that needs judging | `post-scorer` (label editorial-only scoring as such) |
| `src/hfReel.js`, scenes, animation, kinetic type, charts | `motion-effects`, `launch-video`, `vox-explainer`, `animated-chart` (`motion-graphics-skills`) |
| Encoding, safe zones, upload checks | `reel-export` |
| Any new visual concept | `motion-brief-writer`, then `brand.md` + `MOTION.md` |
| Reel retention, safe zones, algorithm and caption SEO | `viral-instagram-reels`, `virality` (Instagram-specific, wins over the LinkedIn pack) |

Two limits: `social-media-skills` is LinkedIn-first, so borrow its rubrics
rather than its formats; and any skill needing Apify, Gemini, Notion or a
LinkedIn export is reference-only here, because this bot renders for free.

Apply their rules inside the existing generator (`src/reelCopy.js`,
`src/hfReel.js`, `src/voiceover.js`): the bot renders unattended, so a rule that
only lives in chat is not applied. The pack's "ask and wait" steps do not apply
to the autonomous daily run — use `brand.md`, `MOTION.md` and the topic extract
as the approved inputs instead.

## Non-negotiables

- One reel per day at 19:30 PKT, idempotent, no reposts without `--force`.
- Zero-cost rendering by default: code-drawn scenes, local Piper voice,
  source-driven copy. `--artwork` / `--ai-copy` opt back into Cloudflare's free
  quota; never require a paid API.
- Facts only from the topic's Wikipedia text. No real people, faces, logos or
  holy figures. Keep `Illustrated with AI.`
- Never queue a silent reel, never overwrite VPS `.env`, `topics.json`,
  `data/state.json` on deploy.
- Validate locally first (`--local-topics`, no `--push`), look at real frames,
  then deploy.
- Commits as `NP5555 <ngs.naeemashraf@gmail.com>`.
