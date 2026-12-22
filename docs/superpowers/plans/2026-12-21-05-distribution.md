# HA Wrapped Distribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the Docker service first and validate an optional HA OS package separately.

**Architecture:** One process serves bundled assets and the local API. The second installation route uses the same service through Supervisor ingress.

**Tech Stack:** Node 26 LTS, TypeScript, SQLite, Vitest, esbuild, native DOM and SVG.

**Spec:** [Approved design](../../../ha-wrapped-design.md). Complete Interface first.

## Global Constraints

- Use the future code repository root for paths. Never implement these tasks in the vault.
- Use HA local dates and ten years of daily summaries. Gaps stay unknown.
- Keep one owner, one service, local assets and anonymous totals. Keep demo data isolated.
- AI requires explicit approval per request. No raw history, tokens or identity data enter prompts.
- Use fictional fixtures. Keep all personal infrastructure details outside the public repository.

## Review Focus

- Demo avoids HA and storage.
- Off-origin mutation fails.
- Failures contain no token.
- LAN exposure stays off by default.
- The app exposes no second network port.

---

### Task 1 — Service boundary

**Create** `src/server.ts`, `src/routes.ts`, `src/demo.ts`. **Test** `tests/server.test.ts`.

**Consumes** Api from Interface, Discovery functions, start, openStore, summarize and windowFor.

**Produces** `createServer(config:Config):Promise<Server> with mode demo, standalone or ingress`.

- [ ] **1. Add failing Vitest cases** in `tests/server.test.ts`. Mock the two imports, listen on an ephemeral loopback port and exercise routes via fetch. Supply only a fake token. Test direct ingress refusal, invalid roles and reset confirmation.

```ts
it('Demo avoids HA and storage', async () => { await boot('demo'); expect(connect).not.toHaveBeenCalled(); expect(openStore).not.toHaveBeenCalled() })
it('Off-origin mutation fails', async () => { expect((await post('api/reset','https://other.invalid')).status).toBe(403) })
it('Failures contain no token', async () => { expect(JSON.stringify(await brokenInventory())).not.toContain('fixture-secret') })
```

- [ ] **2. Run** `npx vitest run tests/server.test.ts`. Expect a missing module, absent file or failing assertion for service boundary.
- [ ] **3. Implement** the contract in the listed files. Provide relative GET api/inventory and api/recap?period=&anchor= plus POST api/preview, api/suggest, api/selection, api/pause, api/delete and api/reset. Match the client methods exactly. Validate owner access, origin and input. Serve assets locally. Require loopback publishing or an owner-only authenticated proxy. Ingress accepts Supervisor requests only. Keep HA URL and token server-side. Return redacted failures and preserve previous reports. Demo uses synthetic fixtures without opening real storage.
- [ ] **4. Verify** with `npx vitest run tests/server.test.ts` and `npm test`. Both must pass.
- [ ] **5. Commit** with `git add src/server.ts src/routes.ts src/demo.ts tests/server.test.ts && git commit -m "feat: add service boundary"`.

### Task 2 — Standalone image

**Create** `Dockerfile`, `compose.yaml`, `.dockerignore`, `README.md`. **Test** `tests/docker.test.ts`.

**Consumes** Server entry point, bundled UI and persistent SQLite volume.

**Produces** `Docker Compose service wrapped on 127.0.0.1:8080`.

- [ ] **1. Add failing Vitest cases** in `tests/docker.test.ts`. Read compose.yaml as UTF-8. Also assert the build context excludes data and local secrets. Smoke-test all six stories without network access beyond loopback.

```ts
it('LAN exposure stays off by default', () => { expect(compose).toContain('127.0.0.1:8080:8080') })
```

- [ ] **2. Run** `npx vitest run tests/docker.test.ts`. Expect a missing module, absent file or failing assertion for standalone image.
- [ ] **3. Implement** the contract in the listed files. Build web/main.ts into dist/main.js and src/server.ts into dist/server.mjs. Copy web/index.html and web/style.css into dist. Use Node 26 LTS, npm ci and a multi-stage build with a non-root runtime. Bundle with esbuild. Mount /data and a read-only secret file. Default to the isolated demo. Document owner proxy, HA access, backup, restore, retention and deletion. Include upstream notices if needed. Verify docker compose config, build, launch, restart and restore in a disposable local environment. A synthetic HA instance must retain the saved selection across restart.
- [ ] **4. Verify** with `npx vitest run tests/docker.test.ts` and `npm test`. Both must pass.
- [ ] **5. Commit** with `git add Dockerfile compose.yaml .dockerignore README.md tests/docker.test.ts && git commit -m "feat: add standalone image"`.

### Task 3 — Second installation route

**Create** `repository.yaml`, `wrapped/config.yaml`, `wrapped/Dockerfile`, `wrapped/DOCS.md`. **Test** `tests/app.test.ts`.

**Consumes** Verified published Docker image and ingress mode.

**Produces** `HA Apps repository and app manifest for amd64 and aarch64`.

- [ ] **1. Add failing Vitest cases** in `tests/app.test.ts`. Parse the YAML with the yaml package. Verify the app resolves relative asset and API paths under an ingress prefix. Test upgrades with a retained mapping.

```ts
it('The app exposes no second network port', () => { expect(manifest.ingress).toBe(true); expect(manifest.ports).toBeUndefined() })
```

- [ ] **2. Run** `npx vitest run tests/app.test.ts`. Expect a missing module, absent file or failing assertion for second installation route.
- [ ] **3. Implement** the contract in the listed files. Only after Docker acceptance, verify current Supervisor requirements. Enable ingress on 8080 and homeassistant_api. Use /data and Supervisor authentication. Keep direct ports closed. Document installation, upgrades and removal. Verify both architectures and a real HA OS sidebar session before advertising support. Defer this package if owner isolation cannot be guaranteed.
- [ ] **4. Verify** with `npx vitest run tests/app.test.ts` and `npm test`. Both must pass.
- [ ] **5. Commit** with `git add repository.yaml wrapped/config.yaml wrapped/Dockerfile wrapped/DOCS.md tests/app.test.ts && git commit -m "feat: add second installation route"`.
