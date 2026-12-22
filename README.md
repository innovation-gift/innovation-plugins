<p align="center">
  <a href="https://innovation-w8lw.onrender.com/">
    <img src="docs/assets/banner.webp" alt="Innovation Plugins — Base and Five Expansion Ruleset Pack" width="100%" />
  </a>
</p>

<h1 align="center"><code>@innovation/plugins</code></h1>

<p align="center">
  Modular 6-set game-plugin pack (<code>base</code>, <code>unseen</code>, <code>echoes</code>, <code>cities</code>, <code>artifacts</code>, <code>figures</code>) and official conflict preset (<code>presets/official.json</code>) built on <a href="https://github.com/innovation-gift/innovation"><code>@innovation/engine</code> and <code>@innovation/card-sdk</code></a>.
</p>

<p align="center">
  <a href="https://innovation-w8lw.onrender.com/">
    <img src="https://img.shields.io/badge/▶_Play_Online-innovation--w8lw.onrender.com-e7c873?style=for-the-badge&labelColor=131728" alt="Play Online" />
  </a>
  <a href="https://github.com/innovation-gift">
    <img src="https://img.shields.io/badge/Org-innovation--gift-4474a8?style=for-the-badge&labelColor=131728" alt="innovation-gift organization" />
  </a>
  <img src="https://img.shields.io/badge/Sets-6_Plugins_(705_Cards)-3e8e68?style=for-the-badge&labelColor=131728" alt="6 Plugins, 705 Cards" />
</p>

> [!NOTE]
> **Unofficial hobby project:** This is a personal, non-commercial hobby project and is **not affiliated in any way with Asmadi Games**, Carl Chudyk, or Board Game Arena.

## Prerequisites

- [Bun](https://bun.sh/) `1.3.14`
- A built sibling checkout of the engine repo at `../innovation` (`bun run build`)

## Commands

```sh
bun install
bun run hash:check
bun run build
bun run typecheck
CATALOG_OPTIONAL=1 bun test
```

To run catalog-backed export freshness and leak tests or regenerate `cards.json`, set `INNOVATION_CATALOG_PATH`:

```sh
INNOVATION_CATALOG_PATH=../innovation/objects/catalog.sqlite bun test packages/base/test/export.test.ts
INNOVATION_CATALOG_PATH=../innovation/objects/catalog.sqlite bun run export:cards
```

## CI Configuration

`.github/workflows/ci.yml` checks out the companion engine repository into `../innovation` via repository variables `ENGINE_REPO` (default `innovation-gift/innovation`) and `ENGINE_REF` (default `main`). The engine is public, so no token is needed; set `secrets.ENGINE_TOKEN` only to check out a private fork.

## Innovation Gift Ecosystem

Part of the [**`innovation-gift`**](https://github.com/innovation-gift) open-source fan ecosystem — [**Play Online**](https://innovation-w8lw.onrender.com/).

- [**`innovation-client`**](https://github.com/innovation-gift/innovation-client) — Browser tabletop UI (React, Bun, SSE, Web Audio, layered themes)
- [**`innovation`**](https://github.com/innovation-gift/innovation) — Deterministic card-game engine, `@innovation/card-sdk`, and HTTP/SSE/SQLite server
- [**`innobot`**](https://github.com/innovation-gift/innobot) — PPO self-play RL harness and ONNX neural bot
- [**`innovation-online`**](https://github.com/innovation-gift/innovation-online) — Docker, Render, and Neon PostgreSQL hosting stack
- [**`innovation-player`**](https://github.com/innovation-gift/innovation-player) — Python CLI client and bot party simulator

## Disclaimer

**Unofficial hobby project — not affiliated with Asmadi Games.** _Innovation_ and _Innovation Ultimate_ are designed by Carl Chudyk and published by Asmadi Games. This repository is a personal, independent, non-commercial hobby project and is **not affiliated in any way with, sponsored by, or endorsed by Asmadi Games**, Carl Chudyk, Board Game Arena, or any other rights holder. Game rules, card names and related trademarks belong to their owners. No card artwork is distributed here. If you hold rights to this material and want something removed, [open an issue](../../issues) and it will be taken down.

## Build tag

`bun run --silent build:tag` prints the checkout's version and short Git SHA.
`bun run build` records it in `dist/build-tag.txt` for the web deployment.
Tracked edits add `-dirty`. A build without Git uses `unknown` for the revision.
This is independent of the individual plugin code hashes.
