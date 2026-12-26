# Global transit verification and launch decision

For the deployed service see [December 26 verification](rider-workflows.md#production-verification-on-december-26-2026) and [schedule recovery](schedule-readiness.md). The activation decisions below describe the original rollout.

## Historical scope

Recorded 2026-10-18 for the global transit branch. SF remains **dark** in both checked-in environments. DC/NYC global planning defaults off. This package makes no production deployment, live SF availability, or official-planner agreement claim. Thirteen legacy contracts plus exactly five global tools remain the public schema boundary.

## Evidence classes

| Evidence | What it establishes | What it does not establish |
| --- | --- | --- |
| Unit, Workerd, golden corpora and prompt fixtures | Deterministic contracts, validated synthetic routing, ambiguity and degradation | Current provider data or real-world route agreement |
| Local pinned conformance | Actual Worker HTTP behavior under frozen MCP requirements | A deployed endpoint, live transit data, or an automatic waiver of diagnostic-fixture failures |
| Wrangler production/preview dry-runs | Bundle generation and declared bindings | Deployment, configured remote secrets, R2 contents, or measured deployed startup/CPU |
| Full authoritative artifact and live snapshots | Not established in this run | Synthetic fixtures cannot substitute for these |
| Production state | No production mutation performed | Branch/config changes do not prove deployment state |

## Reproduce repository and protocol checks

```sh
bun install --frozen-lockfile
bun run build && bun run test && bun run test:apps
bunx vitest run --config vitest.config.ts tests/integration/sfbay-journeys.test.ts tests/integration/dc-nyc-journeys.test.ts tests/unit/prompt-evals.test.ts tests/unit/itinerary-validator.test.ts
bun scripts/run-prompt-evals.ts --dry-run
bun tests/planner-benchmark.ts
bash scripts/run-conformance.sh
```

`build` includes all four TypeScript programs. The committed Apps bundle must remain reproducible (`git diff --exit-code -- public/apps/transit-board.html`). The small planner benchmark includes decode, routing, and independent validation; its p95 is **Bun wall time**, not full-corpus Workers CPU, and its heap delta is not a measured concurrent launch working set.

### Local protocol verification updated 2026-12-26

The runner executes the unmodified `@modelcontextprotocol/conformance@0.2.0-alpha.11` CLI twice. The [checked-in profile](../scripts/mcp-conformance-profile.json) pins the referee code and frozen `requirements/2026-07-28.yaml` by SHA-256. Each build serves the same Worker middleware and request-scoped SDK server. Both runs cover all 37 required server scenarios, 10 optional Tasks scenarios and three pending scenarios.

| Local Worker | Required results on 2026-12-26 | CI gate |
| --- | --- | --- |
| [Diagnostic entrypoint](../tests/conformance/worker.ts) with [SDK fixtures](../tests/conformance/fixtures.ts) | CLI exit 0. 117 successes, zero failures, two warnings about subscription list changes and one informational check. | The official CLI must exit 0. All 120 records must match, including eight follow-up checks unlocked by the diagnostic tools. |
| [Product entrypoint](../src/index.ts) with the public 18-tool catalog | CLI exit 1. 78 successes, 29 absent diagnostic checks, four warnings and one informational check. Product profile passed. | All 112 records must match the product inventory. Each diagnostic gap requires an exact identity, matching error and passing named product tests. |

The diagnostic Worker runs only on loopback with the development environment. It registers real SDK tools, prompts, completion callbacks, resources, progress notifications and signed multi-round input flows. The production entrypoint never imports these fixtures. The official result covers that local diagnostic build. Production release checks must verify the public catalog and live transit data separately.

The shell command and CI require **both gates**. Both inventories check record shape and identity. Three repeated metadata checks are distinguished by `details.fieldIssue`. Unexpected failures, missing follow-up rounds, changed fixture errors, duplicate or truncated results, skipped checks, failed or missing mapped tests, startup failures and interruptions block acceptance. The [experimental gates](conformance-experiments.md) check Tasks and pending scenarios separately. The diagnostic Worker passed 44 Tasks and 32 pending checks. The referee always skips the notification check, so a separate Worker test verifies the subscription stream. The raw product run records 27 Tasks and six pending failures for missing fixtures. All mapped product checks must pass.

The private `transit-mcp-conformance-*` temporary directory contains `summary.json` and `conformance.log` for the diagnostic Worker, `product-summary.json` and `product-conformance.log` for the product Worker, raw check files in `results/` and `product-results/`, mapped test reports, `product-profile.json` and the combined decision in `run.json`. CI retains both summaries, both referee logs and the decision and test reports. Each Worker gets separate local storage with synthetic credentials, coverage off, and no remote routes, analytics or cron. The mapped Workerd tests use the isolated product config through `MCP_CONFORMANCE_WRANGLER_CONFIG`. The runner terminates each owned process group before reusing the loopback port.

| Raw required failure category | Checks | Product evidence / applicability |
| --- | ---: | --- |
| Stateless diagnostic tools absent | 4 | Real capability fallback, no unsolicited requests/logging, and assembled Worker calls. |
| Diagnostic `test_*` tools absent | 7 | Actual 18-tool schemas, text/structured parity, operational errors and progress; product emits no image/audio/mixed tool bodies. |
| Diagnostic `test://` resources absent | 3 | Actual transit JSON resources, versioned entity reads, and errors; no binary product resource path. |
| Diagnostic prompts absent | 4 | Every real prompt/argument variant; product prompts contain text only. |
| Diagnostic MRTR fixtures absent | 10 | Actual station/journey elicitation, signed-state tamper rejection, capability fallback and one-round completion. Sampling, roots, multi-round and prompt elicitation are not product paths. |
| Completion capability absent | 1 | Exact advertised capability set and method-not-found for unadvertised completion. |

This is a product-specific protocol acceptance profile. It is **not full official conformance**, and it cannot establish unimplemented callback/content paths or live transit correctness. The exact per-check mapping remains reviewable in the JSON profile; all applicable official checks still have to pass.

## Historical execution on 2026-10-18

Executed on 2026-10-18 with Bun 1.3.14 and Node 26.7.0. The detailed local operator report is `.superpowers/sdd/2026-10-18-global-transit-core-sf/task-12-report.md` (not committed because the SDD directory is intentionally ignored).

| Check | Recorded result |
| --- | --- |
| `bun run build && bun run test && bun run test:apps` | Exit 0 after review fixes: all four TypeScript programs, 907 unit/integration tests, 33 Workerd tests, 62 browser tests. Generated Apps bundle unchanged. |
| Focused SF/DC/NYC routing, prompt and validator stress | 96 tests passed; all returned journey candidates independently validated. |
| Scripted prompt replay | 11/11 scenarios passed, zero failed; tool-selection agreement 1.0 against fixture traces, **not an LLM evaluation**. |
| Frozen product conformance profile | Exit 0 for v2; all 112 required records present and valid, 29 exact diagnostic classifications, no unknown failures, missing evidence, incomplete checks or inventory errors. Mapped suites: 151 SDK/unit and 33 assembled-Worker tests passed. |
| Full official required score | **Exit 1, not a pass:** 37 required scenarios, 78 successful checks, 29 failed checks across 26 scenarios, four warnings, zero skipped/missing. |
| Optional Tasks extensions | Separately reported: 10 scenarios, 12 successful checks, 30 failed, one skipped. Not required-score deductions. |
| Pending scenarios | Separately reported: three scenarios, 16 successful checks, six failed. Not required-score deductions. |
| Production and preview dry-runs | Both exit 0; each bundle 1973.76 KiB, gzip 490.62 KiB; `index.js` 2,021,130 bytes. Expected binding names present, `SFBAY_MODE=dark` in both. No deployment or startup CPU measurement. |
| Small fixture planner benchmark | 100 samples: p50 5.220 ms, p95 22.714 ms, max 24.585 ms; estimated data working set 1,424,112 bytes; peak heap 9,006,356 bytes and external memory 3,306,888 bytes. These are synthetic local measurements, **not the full-corpus launch gates**. |

Initial local port binding was blocked by sandbox `EPERM`; rerunning with permission for local networking passed. During development, tests exposed an invalid isolated Worker environment/missing mandatory dummy WMATA setting and stale legal-date/CI command assertions; these were corrected and the entire command above rerun green. Self-review added a RED/GREEN regression ensuring skipped or unknown required checks cannot pass the profile. Nonfatal third-party source-map and color-environment warnings remain; no test failures were suppressed.

Task 12 review subsequently found incomplete check-inventory validation, checkout secret loading in mapped Workerd evidence, and descendant leaks after a process leader exited. All were reproduced with failing tests and corrected. Four retained-report mutations (deleted check, missing identity, duplicate identity, truncated scenario) now fail; actual Workerd excludes a disposable checkout's secret canaries; both already-exited and TERM-exiting leaders have their TERM-resistant descendants reaped without touching an unrelated process. Fourteen focused conformance regressions and the full commands above passed after the fixes. Dry-run packaging was not repeated for these script/test/docs-only corrections; the packaged Worker source, public assets and deployment configuration are unchanged.

## Live activation gates

| Gate | Current evidence / decision |
| --- | --- |
| Current 511 regional static artifact | Retrieved read-only on 2026-10-18 at 23:14:33Z: 64,145,418-byte ZIP, SHA-256 `941102cc60dde2379201efcde2ada96b762bcf262adaf37e6aaa9b25efac9234`; 309,456,677 uncompressed bytes. Publication remains blocked by validation. |
| Canonical validator on that artifact | **Failed publication gate:** pinned MobilityData GTFS Validator 8.0.1 emitted five ERROR classes (`block_trips_with_overlapping_stop_times`, `duplicate_key`, `equal_shape_distance_diff_coordinates`, `number_out_of_range`, and `trip_distance_exceeds_shape_distance`). `system_errors.json` was empty. The repository build correctly refused the report. |
| Live realtime compatibility and >=95% scheduled-trip matching | The authorized regional Trip Updates, Vehicle Positions, and Alerts endpoints returned 200 and decoded with the production decoder: 57,831 trip updates, 1,367 vehicles, and 101 alerts. Producer timestamps were 19 seconds old at inspection. The >=95% schedule-match gate remains unpassed because the matching static artifact cannot be published. |
| Freshness, version mismatch, incomplete feeds, cancellation | One live read proved current producer timestamps and decoder compatibility. Sustained polling, quota, expiry, mismatch, incomplete-feed, cancellation, and skipped-stop behavior remains synthetic-only. |
| Full artifact data working set <64 MiB | Unpassed: tiny fixture benchmark only, no full launch corpus/concurrent-request measurement. |
| Planner p95 CPU <250 ms | Unpassed: Bun wall time does not establish Workers CPU; full launch measurement required. |
| Current golden-route agreement | Unpassed: SF/DC/NYC corpora are explicitly synthetic; official planner pages were inspected, but no current itinerary pair was compared. |
| Frozen required protocol product profile | See recorded product result and unchanged full official failures separately; never label the product profile full official conformance. |
| Preview live smoke, attribution acceptance and quota separation | Unpassed; no deployment, secret provisioning, agreement acceptance, or shared-token change performed. |
| Production activation/deployment | Not authorized or performed. Keep dark. |

Current [511 documentation](https://511.org/open-data/transit) confirms token requirements for the regional schedule and realtime feeds and the default 60 requests/hour per token. An operator-authorized token was stored only in the ignored, mode-`0600` local `.dev.vars`; its value and token-bearing URLs are excluded from repository artifacts. Four read-only provider requests were made. No Cloudflare analytics or production state was queried.

## Three-city prompt stress and disagreement review

The prompt replay tests 11 fixed scenarios covering resolved client context, ambiguous endpoints, SF/DC/NYC journeys, stale departures, impossible routes, agency-text injection, future windows, observed vehicles, and coverage discovery. `toolSelectionAccuracy` is agreement of a scripted trace with the expected tool. Its 100% score is not LLM accuracy: no model chooses a tool or generates an answer. The real SDK golden corpora and independent validator tests provide the separate routing evidence; illustrative prompt results alone are not routing tests.

Acceptance requires zero invalid returned legs across every returned candidate, positive expected journey recall, no silent endpoint selection, an explicit unavailable result with no itineraries for impossible/canceled service, correct scheduled-only reasons for stale/missing realtime, and inert labelled provider text. Mutation cases prove wrong-way Red Line, reversed stops, bad transfers, skipped/canceled service, expired schedules and version mismatches are rejected. Caller ambiguity must retain candidates for clients without elicitation. Public user travel data must never be copied into a report.

Use only public synthetic test endpoints for external comparison. For the current authoritative corpus, compare Pier 39–SFO, Embarcadero/Millbrae BART–Caltrain, a Muni-only trip, a Caltrain-only trip, and a SamTrans airport trip. Compare DC Dupont–DCA and representative NYC local/express/transfer journeys separately before claiming their global planning is live. Inspect the [SFMTA planner](https://www.sfmta.com/trip-planner), [BART planner](https://www.bart.gov/planner), [Caltrain schedules](https://www.caltrain.com/schedules), and the official SamTrans site. These source pages were checked on 2026-10-18; opening a planner is not evidence of a matching itinerary. The attempted SamTrans `/plan-your-trip` page did not return usable content.

For each comparison, record a case ID, public endpoints, exact departure instant/timezone/service date, retrieval time, static hash, realtime producer/ingestion timestamps, modes, walking limit, transfers and arrival. Save a credential-free official URL or approved public evidence. On disagreement, classify the difference (input resolution, service date, topology/direction, cancellation, transfer/walk allowance, or stale snapshot), re-run the independent validator, and inspect canonical agency facts. Neither comparator wins by default. Keep the case blocked until a reviewed fix or documented evidence resolves it; never rewrite a fixture to imitate a preferred answer. No current official-planner agreement was established in this task.

## Packaging and copy boundary

For packaging only, use Node-backed Wrangler and fresh directories:

```sh
production_out=$(mktemp -d /tmp/transit-production.XXXXXX)
preview_out=$(mktemp -d /tmp/transit-preview.XXXXXX)
node node_modules/wrangler/bin/wrangler.js deploy --dry-run --env "" --outdir "$production_out"
node node_modules/wrangler/bin/wrangler.js deploy --dry-run --env preview --outdir "$preview_out"
```

Inspect bundle/gzip sizes and binding names, never credential values. Expected bindings: `REGION_FEED_HUB`, `TRANSIT_ARTIFACTS`, `MCP_RATE_LIMITER`, `ANALYTICS`, `ASSETS`, plus public origin/allowlist, environment and dark mode variables. A bundle size is not an artifact working-set measurement. A local readiness check is startup evidence only for the local Worker.

README, docs/SEO metadata, `llms.txt`, `/info`, privacy and terms describe the stable global catalog and conditional data truthfully. Landing-page/OG/registry copy already limits live coverage to DC/NYC and keeps SF in development; no live SF marketing was restored. Free anonymous access, no client credential requirement, no account/session store, and finite aggregate telemetry remain unchanged. The [rollout guide](sfbay-rollout.md) lists the remaining authoritative ingestion/uploader work and exact conditional activation sequence.
