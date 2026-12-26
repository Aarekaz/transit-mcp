# MCP server conformance

Run `bash scripts/run-conformance.sh` after installing locked dependencies. The command starts three isolated loopback Workers in sequence and prints a private results directory. Keep the checkout stable during a run. Wrangler reloads on source edits and a reload discards the local SDK's in-memory fixture tasks.

The [profile](../scripts/mcp-conformance-profile.json) pins the unmodified `@modelcontextprotocol/conformance@0.2.0-alpha.11` CLI and its `2026-07-28` manifest by hash. The [runner](../scripts/run-conformance.mjs) requires both positive runs to pass and checks the complete bare catalog for regressions. Incomplete scenarios, missing or duplicate records, changed identities, unexpected skips and failed product tests all block release. The CLI scores only the required scenarios. The release gate also checks the experimental inventory.

## Release checks

| Local Worker | Official CLI scope | Observed checks |
| --- | --- | --- |
| [Transit MCP with local fixtures](../tests/conformance/worker.ts) | All 50 scenarios via `--requirements 2026-07-28` | 117 required, 44 Tasks and 32 pending passed. Zero failures, two list-change warnings, one informational record and one upstream skip. |
| [Native product](../src/index.ts) | Nine catalog-independent scenarios via `--scenario` and `--spec-version 2026-07-28` | 24 required and 14 pending passed. Zero failures and one informational record. |
| Native product regression control | All 50 scenarios via `--requirements 2026-07-28` | Raw CLI exit 1. 109 passed, 62 fixture-dependent failures, four warnings, one informational record and one upstream skip. |

The nine native scenarios check tools, prompts and resource listings, concurrent POSTs, resource misses, DNS rebinding protection, caching, unsupported input methods and standard HTTP headers. The CLI cannot select individual checks within a scenario. The mandatory third run protects the remaining native successes, including checks in mixed scenarios such as `server-stateless`.

The local fixture entrypoint loads the production Worker middleware and request-scoped SDK server. It adds the prescribed [tools, prompts and resources](../tests/conformance/fixtures.ts), [task jobs](../tests/conformance/tasks.ts) and [schema and header examples](../tests/conformance/schemas.ts). Only task follow-ups carrying a local fixture ID use the isolated diagnostic store. Rider tasks and status subscriptions use the product handlers. The production entrypoint has no import or runtime switch for the fixtures.

The [catalog test](../tests/unit/conformance-fixtures.test.ts) compares every native tool, prompt, resource and template with its entry after registration of the fixtures. Separate tests cover actual transit prompt completions, input flows, structured results, error handling, progress, and JSON Schema 2020-12 inputs and outputs on all 18 rider tools. The diagnostic custom-header tool checks SDK decoding and mismatch handling without requiring riders to duplicate arguments in headers.

## Native regression control

Every release run checks the identities of all 109 prior native successes. Each remaining failure must match the original scenario, ID, case and cause and have successful evidence on the fixture-equipped Worker. A new failure or lost positive check blocks release even if the total number of failures stays the same. When a prerequisite starts succeeding, the runner requires all newly enabled follow-ups. It accepts a fully passing bare audit.

Run `bash scripts/run-conformance.sh --audit-bare` to send the complete frozen suite directly to the 18-tool catalog without loading any fixtures. The command preserves the referee's exit code and raw files. The observed exit is 1 with 29 required, 27 Tasks and six pending failures. The hard-coded test names are absent, and some follow-up checks cannot run. For example, the public server completes `commute-planner` arguments while the referee asks for `test_prompt_with_arguments`.

The release run writes `probe-coverage.json` with one entry per original failing scenario and check ID. Sixty checks retain their IDs. Two setup errors disappear when their prerequisites exist. For those, the gate requires both request-state removal checks and every positive and negative custom-header case. Repeated IDs must match by case name. All 62 entries must resolve to successful checks on the fixture-equipped Worker. This establishes full fixture coverage locally. It does not establish a passing unfiltered referee score on the public catalog.

## Task notifications and evidence

The pinned referee unconditionally skips `tasks-status-notifications` before making a request. Its older probe watched the original tool call. The [Tasks specification](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks) uses a separate `subscriptions/listen` stream. The runner preserves that precise skip, requires passing [Worker tests](../tests/workers/mcp-tasks.test.ts) and runs the [task probe](../scripts/probe-tasks.ts) through both local Workers. The probe checks discovery, planning, stream acknowledgment, terminal status, polling and cancellation after completion. Local coverage is disabled and credentials are synthetic. Check actual itinerary availability separately on a deployment as described in [background trip planning](mcp-tasks.md).

Inspect `run.json` for the combined decision, `summary.json` and `product-summary.json` for the positive runs, and `results/` and `product-results/` for individual official checks. The mandatory control retains `bare-conformance.log`, `bare-summary.json`, `bare-results/` and the separate regression decision in `bare-control.json`. The standalone `--audit-bare` command uses the original `product-*` output names. CI retains the individual checks, summaries, logs and mapped `product-unit.json` and `product-workers.json` reports.
