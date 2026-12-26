# MCP Tasks and experimental conformance

Run `bash scripts/run-conformance.sh` with the locked dependencies installed. The command starts two isolated local Workers in sequence and prints the private results directory. Both receive the same frozen `2026-07-28` server suite from `@modelcontextprotocol/conformance@0.2.0-alpha.11`.

Keep the checkout stable during a run. Wrangler reloads on source changes and a reload discards the diagnostic SDK's in-memory task handles. If `worker.log` shows a reload, rerun from a stable checkout before comparing results.

The CLI scores 37 required scenarios. It also runs ten Tasks scenarios and three pending scenarios. The [runner](../scripts/run-conformance.mjs) enforces a separate release gate on those 13 scenarios even when the CLI exits successfully. The [profile](../scripts/mcp-conformance-profile.json) pins the referee, manifest, check IDs, repeated header cases by name and exact conditional branches. Missing, duplicated, renamed or newly skipped experimental checks fail the gate.

## Reading a run

| Scope | Required | Tasks | Pending |
| --- | --- | --- | --- |
| Local diagnostic Worker | 117 passed, 2 warnings, 1 informational | 44 passed, 1 upstream skip | 32 passed |
| Local product Worker, raw referee | 78 passed, 29 failed, 4 warnings, 1 informational | 15 passed, 27 failed, 1 upstream skip | 16 passed, 6 failed |

The diagnostic run uses the real Worker router, SDK, request-state codec and middleware. The [loopback-only entrypoint](../tests/conformance/worker.ts) adds the referee's [named jobs](../tests/conformance/tasks.ts) and [schema and header tools](../tests/conformance/schemas.ts). A local Durable Object keeps the SDK task handles, cancellation signals, timers and input responses together across HTTP requests. The diagnostic tools are absent from the production entrypoint.

The raw product CLI exits 1. Its 18 rider tools omit the referee's synthetic catalog, so several scenarios stop before follow-up checks. The product gate requires the exact recorded failures and successful product tests. An absent Tasks capability, changed error, malformed record or failing mapped test blocks the release. The raw results remain unchanged.

- **Tasks.** The referee uses named tools such as `slow_compute`, `failing_job` and `confirm_delete`. Product [Worker tests](../tests/workers/mcp-tasks.test.ts) exercise the real `plan_trip` path, capability negotiation, synchronous compatibility, result retrieval, cancellation, expiry and status streaming.
- **JSON Schema.** The pending scenario looks up `json_schema_2020_12_tool` by name. A separate [catalog test](../tests/unit/conformance-fixtures.test.ts) checks the input and output schemas of all 18 rider tools for draft 2020-12.
- **HTTP headers.** Standard routing checks run against both Workers. Five custom-header checks require a tool with an `x-mcp-header` annotation. The diagnostic tool exercises the SDK's decoding and mismatch handling. No rider argument requires a second copy in a request header.

The two diagnostic warnings concern tool and prompt list changes. The catalog is static during the observation window.

## Task notifications

The pinned referee unconditionally skips `tasks-status-notifications` before making a request. Its older probe watched the original tool call. The [Tasks specification](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks) uses a separate `subscriptions/listen` stream. The gate requires the referee's exact skip record and independently requires passing Worker tests for the stream and rejection paths.

Use the [background planning probe](../scripts/probe-tasks.ts) against a running deployment to verify capability discovery, stream acknowledgment, task status, completion, polling and terminal cancellation. See [background trip planning](mcp-tasks.md) for usage and privacy rules. Check route availability separately from task completion. Local conformance uses synthetic credentials with transit coverage disabled.

## Evidence

`summary.json` and `product-summary.json` retain the raw CLI counts. Their `notScored` field describes the upstream CLI. Inspect `run.json` and `product-profile.json` for the additional gates, `results/` and `product-results/` for individual wire checks, and `product-unit.json` and `product-workers.json` for the mapped tests. Keep the local directory private.
