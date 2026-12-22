---
tags: [dev, infra]
---
# HA Wrapped design

Approved · 21 December 2026

A household can ask “What happened this week?” and see an illustrated answer using the devices it already owns. Every number opens its chart, source and limitations. Home Assistant (HA) handles live dashboards and controls.

Think of a photo album. Each story is a caption. The chart shows which days have pictures. Missing days stay blank, even years later.

## Approaches

| Approach | Benefit | Cost |
|---|---|---|
| Extend a recap project | Existing presentation and installation | A fork inherits another project's release cycle and data model |
| HA integration and dashboard card | Direct access to HA features | Couples the experience to HA internals and deployment |
| Independent Docker app with an HA Apps package | One portable service, local storage and a consistent wizard | Own the connector, packaging, discovery and calculations |

The selected direction is an independent open-source app. Standalone Docker comes first. The same service can later run through Settings → Apps on HA OS. The public distribution includes only fictional examples. Check upstream notices before reusing any code.

## Experience

[Setup wizard](files/ha-wrapped-design/discovery.html) · [Six illustrated stories](files/ha-wrapped-design/stories.html)

These local studies define the interaction and visual direction. Their readings and AI replies are fictional. The rules below govern production calculations.

1. Connect the server to one HA installation or choose the isolated demo. Show the instance name and time zone. Explain missing permissions.
2. Discover compatible entities by area, device class and unit. Offer search, area filters and manual labels when registry access fails. Confirm the selected devices. Exclude private rooms by default.
3. Show matches immediately. Optional AI explains combinations, asks for clarification and suggests missing capabilities. The complete setup works offline with local HA.
4. Review the source and calculation for each story. Confirm ambiguous roles such as grid import versus solar export. A generic power plug remains unassigned until the owner labels it. Skipping it blocks only dependent stories.
5. Preview a clearly labelled sample week. Save the selected stories and mappings explicitly. Start collection only after saving. Offer discovery again for newly installed sensors. Never enrol them automatically.

A home with one supported sensor gets one useful story. With no matches, show the missing measurement and a route to the demo. Never fabricate results.

### Reading a recap

Open the current week. Offer week, month, quarter, year and decade. Preserve the selected story and chart state across changes. Support previous and next periods up to today. Show the exact dates, last successful import and measured coverage.

Use the HA time zone, Monday weeks, calendar quarters and decades starting in years ending in zero. Use inclusive starts and exclusive ends. Clip the current period at the latest completed local day. Show “Collecting” before the first completed day. A Monday can link to last week.

Group weeks and months by day, quarters and years by month, decades by year. Compare equal elapsed local days in the previous period where available. Suppress comparisons with missing intervals or unequal spans. Never infer a trend from a partial rebuild.

Use the same local SVG scenes in system, light and dark themes. Each story has a headline, a factual sentence, an illustration and “See the numbers”. The expanded view shows labelled bars, units, source, denominator and a text table. Distinguish missing data from zero with patterns and text. Support keyboard navigation, reduced motion and a 320 px viewport. No external fonts, scripts or telemetry.

## Catalogue and evidence

The first release includes six story families. Each family can have multiple variants. Use explicit mapping roles and compatible units. Show measured intervals, counts and estimates separately.

| Family | Input and calculation | Limit |
|---|---|---|
| Room activity | Union the selected occupancy intervals per room. Sum elapsed seconds. Optional motion events count active nights from midnight to 05:00. | Motion alone cannot establish duration. Pets can trigger sensors. No identity claims. |
| Electricity | Sum grid import increments in kWh. Show daily peaks and the midnight–05:00 share when hourly increments exist. | Never add appliance totals to the grid total. Exclude unexplained resets. |
| Air | Divide seconds below 1,000 ppm by valid CO₂ seconds. Compare time-weighted means during occupied and clear intervals in the same room. | Require both denominators. Hourly averages cannot establish time below a threshold. |
| Laundry or dishes | Count completed runs of a confirmed appliance. Use its cycle state or an owner-confirmed power profile. | Label power-derived counts as estimates. Discard interrupted runs. |
| Doorbell | Count distinct press events. Find the longest consecutive run of complete days with zero presses. | Gaps break streaks. A press proves neither a visit nor a delivery. |
| Pet activity | Count closed-to-open transitions on a confirmed flap. Count the midnight–05:00 subset separately. | One opening need not equal one visit. |

Example acceptance cases include 30 valid minutes below the CO₂ threshold in 45 observed minutes out of 60. Show 66.7% below the threshold and 75% coverage. Two overlapping presence intervals of 20 minutes each with 5 minutes in common yield 35 minutes. A missing year in a decade remains blank.

## AI discovery

Built-in rules produce eligible stories without a model. AI can rank matches and explain why they matter. It cannot change a mapping, enable a story, run code or calculate results.

Start with an explicitly chosen HA AI Task provider. A compatible endpoint can follow later. AI starts off. Before each request show the destination, exact prompt, selected aliases, classes, units and allowed catalogue identifiers. Explain that providers may operate in the cloud. Allow edits or cancellation. A selection change clears consent and stale suggestions.

Use temporary aliases. Omit entity identifiers, room names, addresses, readings, history, credentials and personal labels. Let users inspect their own text before transmission. Treat returned text as untrusted. Accept only known story identifiers, selected aliases and short plain-text explanations. Validate every role locally. Keep unavailable ideas separate from enabled stories. On timeout, refusal or malformed output, preserve offline matches and all selections.

| Prompt | Expected response |
|---|---|
| Surprise me | Suggest comparing CO₂ during occupied and empty hours if both sensors cover the same area. |
| Find wasted energy | Suggest the overnight share. Explain that consumption alone cannot establish waste. |
| What about my cat? | Offer flap activity only for a confirmed contact. Otherwise explain the missing input. |
| What could €30 unlock? | Suggest a suitable contact sensor and a story. Do not promise prices or order hardware. |

## Engineering decisions

The builder chooses internal module boundaries, chart implementation and illustration details.

- One Node 26 LTS service with TypeScript, local browser assets and SQLite on a persistent volume. One process owns collection and reads. No separate scheduler or cloud account.
- Standalone Docker binds to loopback by default. Require an authenticated proxy for network access. The server reads the HA URL and mounted token. The browser never receives the token. Use read operations except the explicit AI Task request. The later Apps package uses Supervisor access and ingress.
- Read HA metadata and statistics through WebSocket and selected history through REST. Prefer registry identity across renames. Pause ambiguous replacements for review. Never read the recorder database directly.
- After save, import retained records for selected roles only. Use long-term energy sums where available. Reconcile completed days at startup and daily at 03:15 local time. Reprocess the last seven retained days for late events. Recover older gaps when HA still has records. Preserve verified older summaries when detail expires.
- Keep raw observations in memory during processing. Split intervals at local midnight and preserve actual elapsed time across daylight saving changes. Require a known initial state. Unknown and unavailable intervals contribute no measured time. Carry valid state across midnight only with continuous evidence.
- Store daily counts, sums, weighted numerators, denominators, coverage and source quality. Use a unique key of mapping version, metric and local date. Replace atomically on replay. Sum components before division. Show partial coverage and exclude incomplete days from records. Missing evidence never becomes a zero.
- Retain daily summaries for ten years by default. Show the earliest available date. Permit pause, per-story deletion and full reset. Redact logs. Never store AI prompts or raw event timelines. Demo mode has no access to the real database or HA.
- Keep raw occupancy, wearable identification, bathroom tracking, camera analysis, automatic publishing and appliance control outside the first release. No cameras in bedrooms or bathrooms.

## Release checks

A fresh Docker installation must support the demo, offline setup and optional AI with the same review step. A denied registry request must permit manual mapping. A failed import must preserve the previous recap and expose the gap. A restart must not duplicate counts. Verify all five periods, both palettes, keyboard controls, empty homes, a single meter and incomplete years. Verify that only an approved AI request leaves the local service for inference.

## Evidence and access rules

- Run one owner-only instance. Restrict the authenticated proxy to the owner. Every admitted user has full control. Shared viewing requires a later access model.
- Subscribe to approved HA state changes and supported doorbell events after save. Check the HA connection every 30 seconds. A failed check ends coverage at the last success. Resume after a fresh state snapshot. Treat coverage as observed HA availability. A silent physical sensor failure can remain undetected.
- Keep counters and the latest checkpoint in SQLite. Commit each event and each heartbeat atomically. Discard payloads after reduction. Deduplicate repeated event IDs within the active session. An event-only device starts at subscription. Offline intervals remain unknown. A connection gap cannot establish silence.
- A historical transition list alone cannot certify continuous coverage. Mark reconstructed intervals as estimates unless independent availability history covers the interval. Use estimates only in labelled summaries. Never extend a quiet streak through them. A day without evidence stays blank. Keep live counts separate from history imports and never add overlapping observations.
- A confirmed role or source change starts a new mapping version at the next local midnight. Stop the old mapping immediately. Mark the remaining day incomplete. Keep prior versions labelled and separate. A correction can delete a mistaken version and rebuild only from available evidence. Renaming a label preserves the version.
