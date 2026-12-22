# HA Wrapped Measurement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn selected observations into reproducible daily evidence.

**Architecture:** Use pure functions before storage. Store integer elapsed seconds and unrounded components.

**Tech Stack:** Node 26 LTS, TypeScript, SQLite, Vitest, esbuild, native DOM and SVG.

**Spec:** [Approved design](../../../ha-wrapped-design.md). Start in an empty code repository. Create package.json and package-lock.json as task 1 test setup. Use npm init -y, npm pkg set type=module "scripts.test=vitest run", then npm install -D vitest typescript @types/node@26 jsdom esbuild yaml.

## Global Constraints

- Use the future code repository root for paths. Never implement these tasks in the vault.
- Use HA local dates and ten years of daily summaries. Gaps stay unknown.
- Keep one owner, one service, local assets and anonymous totals. Keep demo data isolated.
- AI requires explicit approval per request. No raw history, tokens or identity data enter prompts.
- Use fictional fixtures. Keep all personal infrastructure details outside the public repository.

## Review Focus

- Spring daylight saving days contain 23 hours.
- Autumn daylight saving days contain 25 hours.
- A decade starts on the zero year.
- Overlap cannot inflate time.
- Short coverage must not change the denominator.

---

### Task 1 — Calendar windows

**Create** `src/time.ts`, `package.json`, `package-lock.json`. **Test** `tests/time.test.ts`.

**Consumes** HA IANA timezone and ISO dates.

**Produces** `windowFor(day:string, period:Period, zone:string): Window and bins(w:Window): Window[]`.

- [ ] **1. Add failing Vitest cases** in `tests/time.test.ts`. In the test, hours(d) divides the difference between adjacent local midnights in Europe/Brussels by 3600000, using the daily bin for d in bins(windowFor(nextDay, 'month', zone)), or the difference of adjacent start boundaries on a month change. Also exercise Monday, month and quarter boundaries.

```ts
it('Spring daylight saving days contain 23 hours', () => { expect(hours('2026-03-29')).toBe(23) })
it('Autumn daylight saving days contain 25 hours', () => { expect(hours('2026-10-25')).toBe(25) })
it('A decade starts on the zero year', () => { expect(bins(windowFor('2026-12-21','decade','Europe/Brussels'))).toHaveLength(7) })
```

- [ ] **2. Run** `npx vitest run tests/time.test.ts`. Expect a missing module, absent file or failing assertion for calendar windows.
- [ ] **3. Implement** the contract in the listed files. Use Temporal in Node 26. Define Period as week, month, quarter, year or decade. Return {start,end} epoch milliseconds for the calendar period through local midnight starting day. Use Monday and January boundaries. Bin by day, day, month, month and year respectively. At a boundary return an empty current window. Support a previous-period anchor. Compare only equal complete spans.
- [ ] **4. Verify** with `npx vitest run tests/time.test.ts` and `npm test`. Both must pass.
- [ ] **5. Commit** with `git add src/time.ts package.json package-lock.json tests/time.test.ts && git commit -m "feat: add calendar windows"`.

### Task 2 — Daily evidence

**Create** `src/measure.ts`, `src/stories.ts`. **Test** `tests/measure.test.ts`.

**Consumes** Window from src/time.ts and ordered observations {at:number,role:string,value:number|string|null,id:string}.

**Produces** `reduceDay(w:Window, events:Observation[]): Fact[] and summarize(days:Fact[],period:Period,w:Window): Summary[]`.

- [ ] **1. Add failing Vitest cases** in `tests/measure.test.ts`. Export unionSeconds(ranges:[number,number][]):number and air(below:number,valid:number,expected:number) in measure.ts. Return null for undefined percentages. Assert that an unknown day breaks a zero streak, duplicate presses count once, and an interrupted cycle counts zero.

```ts
it('Overlap cannot inflate time', () => { expect(unionSeconds([[0,1200],[900,2100]])).toBe(2100) })
it('Short coverage must not change the denominator', () => { expect(air(1800,2700,3600)).toEqual({below:66.7,coverage:75}) })
```

- [ ] **2. Run** `npx vitest run tests/measure.test.ts`. Expect a missing module, absent file or failing assertion for daily evidence.
- [ ] **3. Implement** the contract in the listed files. Export Fact with metric, date, mappingVersion, numerator, denominator, validSeconds, expectedSeconds and quality (observed, estimated or missing). Sum components before division. Define Summary as {id:string, title:string, value:number|null, unit:string, bins:{label:string,value:number|null}[], coverage:number, source:string, quality:string, lastImport:string}. Implement the six catalogue rows including motion nights, overnight grid and flap shares, weighted air gap and silence streaks. Union overlapping presence. Bound intervals by availability and midnight. For confirmed plug profiles start above the configured watts for two minutes and finish below the configured idle watts for five. Carry state across midnight and count on completion. Reject gaps and duplicate event IDs. Prefer confirmed native cycle ends.
- [ ] **4. Verify** with `npx vitest run tests/measure.test.ts` and `npm test`. Both must pass.
- [ ] **5. Commit** with `git add src/measure.ts src/stories.ts tests/measure.test.ts && git commit -m "feat: add daily evidence"`.
