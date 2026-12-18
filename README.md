# `@innovation/plugins` (Private)

Private game-plugin pack (`base`, `unseen`, `echoes`, `cities`, `artifacts`, `figures`) and official conflict preset (`presets/official.json`) built on top of `@innovation/engine` and `@innovation/card-sdk`.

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

`.github/workflows/ci.yml` checks out the companion engine repository into `../innovation` via repository variables `ENGINE_REPO` (default `chakib-belgaid/innovation`) and `ENGINE_REF` (default `main`), using `secrets.ENGINE_TOKEN` when checking out a private engine repo. CI runs green once the engine repo is published at that repository and ref.

## Disclaimer

**Unofficial fan project.** _Innovation_ and _Innovation Ultimate_ are designed by Carl Chudyk and published by Asmadi Games. This repository is an independent, non-commercial project with no affiliation with, sponsorship by, or endorsement from Asmadi Games, Carl Chudyk, Board Game Arena, or any other rights holder. Game rules, card names and related trademarks belong to their owners. No card artwork is distributed here. If you hold rights to this material and want something removed, [open an issue](../../issues) and it will be taken down.
