# `@innovation/plugins` (Private)

Private game-plugin pack (`base`, `unseen`, `echoes`, `cities`, `artifacts`, `figures`) and official conflict preset (`presets/official.json`) built on top of `@innovation/engine` and `@innovation/card-sdk`.

## Prerequisites

- [Bun](https://bun.sh/) `1.3.14`
- A built sibling checkout of the engine repo at `../innovation` (`bun run build`)

## Commands

```sh
bun install
bun run build
bun run typecheck
CATALOG_OPTIONAL=1 bun test
```
