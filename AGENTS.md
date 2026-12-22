# AGENTS.md: ha-wrapped

Illustrated calendar recaps for Home Assistant. One self-hosted, single-owner service. Not a live dashboard.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node 26 LTS, pinned in `mise.toml` |
| Language | TypeScript, strict. The approved design names it. It is a documented exception to the shared JavaScript standard. |
| Storage | `node:sqlite` on one persistent volume |
| Client | Native DOM and SVG, bundled with esbuild |
| Tests | Vitest |

## Commands

| Command | Purpose |
|---|---|
| `npm run check` | Verification gate: lint, format, type-check and tests. Run it before work counts as done. |
| `npm test` | Tests only |
| `npm run build` | Bundle into `dist/`. Fails when the code of a package enters it. |
| `npm run smoke` | Runs the image with a synthetic home. Needs Docker, so CI runs it. |
| `npm run smoke:app` | Runs the image as a Home Assistant app, with a fake Supervisor. Also in CI. |

## Repository rules

- This repository is public. Fixtures, examples and docs are fictional. Never commit real entity names, hosts, readings, tokens or personal paths.
- `main` integrates. Every change lands by a rebased pull request.

## Invariants

- Missing evidence is `null`, never zero.
- Dates are Home Assistant local dates. Elapsed time uses real seconds across daylight saving changes.
- Sum components before division. Never average percentages.
- The browser never receives the Home Assistant token.
- No AI request leaves without approval of that exact payload.
- Demo mode never opens real storage or a Home Assistant connection.
- Raw observations stay in memory. Storage holds daily summaries and the minimal live checkpoint.

## Docs

| Code path | Doc |
|---|---|
| `src/`, `web/` | [Approved design](ha-wrapped-design.md) |
| `web/` | [Fictional prototypes](files/ha-wrapped-design/) |
| `wrapped/`, `repository.yaml` | [Home Assistant app](wrapped/DOCS.md), not published |
| All tasks | [Implementation plans](docs/superpowers/plans/) |
