# Can I still make this trip?

## Goal and constraints

A rider should be able to ask for a trip, see the weakest connection, and check it again from where they actually are. The host handles language, rider choices and notifications. Transit MCP reads public transit data, validates the itinerary and reports the evidence. The service remains anonymous and read-only. An opt-in background task stores an encrypted request or result with a five-minute access window. It runs no language model.

The December 26 release includes the rider tools, skills, discovery, events, schedule recovery and production checks. The release gate requires the pinned official scenarios on an isolated fixture build and independent checks of the production catalog. Verify all three regions, real journeys and the published skill on the public host. Preserve the 18 rider tools and never serve diagnostic resources or sampling exercises to riders.

## Calls a host can make

1. Start with the five global tools. Use `plan_trip` directly for a journey. Use `get_departures` with `toStop` for a direct ride, `find_transit` for unresolved entities or readiness, `get_service_status` for disruptions and rechecks, and `get_vehicle_status` for observed vehicles. A host with [tool search](https://developers.openai.com/api/docs/guides/tools-tool-search) can defer the 13 compatibility definitions. They remain available for station lookups, including during some timetable failures.
2. For a deadline, supply `arriveBy` with an offset in place of `departAt`. The planner searches the preceding window, starting no earlier than now. It retains later departures during the forward search, then independently validates the options. A requested buffer applies once per boarding after the greater of movement time and the transfer minimum. In-seat continuations incur no new boarding. Agency time, dated ride identity and the original constraints travel with the result.
3. Compare `leaveBy`, `boardings[].marginSeconds`, `walkVerified` and `sharedWith`. The last field uses one-based option numbers. A shared vehicle is a common failure point. Explain unverified walks. A platform and equipment check cannot prove a continuous accessible path. If `outcome` is `choose_place`, resolve the labeled readings first. Only `nextAction: "retry_with_routes"` calls for one guided retry.
4. The full result remains the default. In compact mode, read `options` and send the selected `recheckRef` unchanged. If an option cannot be encoded within the limit, use the full `itineraries` fallback. Treat both as private. The reference uses authenticated encryption, a purpose-specific derived key, a random nonce and a bounded compressed payload. It expires an hour after the validation window. Key rotation invalidates outstanding references. No journey store is required.
5. Pass rider-confirmed progress. Use `not_started` at the origin, `at_stop` on the boarding platform, or `on_board`. For the latter two, copy the zero-based transit `legIndex` from the relevant boarding. A skipped boarding behind an onboard rider is ignored. The next alighting, remaining transfers, access and deadline still matter. Without progress, a past leave time triggers a request for confirmation. `recheck.basis` identifies ride evidence independently of alert freshness.
6. On failure, `recover: true` attempts one constrained search from a confirmed origin or platform. The optional alternative is separate from the original result. After a transfer, its boundary must validate against the preceding trip. If a rider is still aboard, confirm where they get off before rerouting. A compatible host can request the missing stage in one signed form round. Declining stops recovery.

These synthetic requests show the argument shapes. Use the rider's actual date, time zone, origin and destination.

```json
{
  "coverage": "nyc",
  "origin": { "query": "Penn Station" },
  "destination": { "query": "Grand Central" },
  "arriveBy": "2027-01-12T09:00:00-05:00",
  "accessibility": "step_free",
  "boardingBufferSeconds": 60,
  "detail": "compact"
}
```

```json
{
  "recheckRef": "<copy the selected option's reference>",
  "progress": { "stage": "not_started" },
  "recover": true
}
```

## Host integrations

| Surface | How to use it | Limit |
| --- | --- | --- |
| [Tasks](mcp-tasks.md) | Opt into background `plan_trip` and follow its result by polling or status stream. | Keep the five-minute task ID private. The host handles delivery to the rider. |
| [BART](https://www.bart.gov/schedules/developers/gtfs-realtime) | On `get_vehicle_status`, read `predictedStops` for fresh estimates when no vehicle is observed. | An estimated call cannot establish a train's current location. |
| [Skills](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills) | Read `skills/list`, `skills/get`, then `resources/read` at `skill://transit-mcp/SKILL.md`. The HTTP copy and the [installable file](../skills/transit-mcp/SKILL.md) have identical bytes. | Experimental host support. Check the manifest digest and apply the host's trust policy. |
| [Events](https://modelcontextprotocol.io/extensions/events/overview) | Poll `transit.service_changed` with `coverage` and optionally `routeRef`. Read status initially and after a change or `truncated: true`. Keep the cursor in the host. Deduplicate by event ID. | The server suggests a two-minute poll interval. Cursors expire after 30 minutes. The host cancels by stopping polling. Intervening changes that revert can be missed. This service never texts the rider. |
| [Server Card](https://github.com/modelcontextprotocol/ext-server-card) | Read `/.well-known/ai-catalog.json`, then `/server-card.json` and `/skills/transit-mcp/SKILL.md`. | Experimental discovery documents use configured public URLs. Ordinary Streamable HTTP clients can still connect directly. |
| [MCP Apps](https://apps.extensions.modelcontextprotocol.io/api/documents/Patterns.html) | Compare options in Transit Board, confirm progress and recheck through the host. | The plain JSON and text paths remain usable without an app. |
| Operations | Follow the [schedule readiness guide](schedule-readiness.md) for feed horizons, service-hour checks and recovery. | Schedule dates and transport health alone cannot establish that a trip is usable. |

## Evidence and limits

Measurements are UTF-8 bytes of minified JSON. The earlier baseline came from the public endpoint. The revision was measured locally with `bun scripts/measure-transit-tools.ts`. Definition measurements include name, description and input schema. The full catalog also includes expanded output contracts.

| Measure | Earlier | Revision |
| --- | ---: | ---: |
| Five primary definitions | 14,176 | 11,236 |
| All 18 definitions | 18,991 | 16,051 |
| Full tools array | 81,841 | 91,521 |
| Installable skill, whitespace-delimited words | 745 | 421 |

The [network integration test](../tests/integration/network-planner.test.ts) returned 5,662 bytes in full and 3,521 bytes in compact mode for a synthetic Pier 39 to SFO deadline trip. Both gave the same steps and boardings. Compact revalidation succeeded. These sizes do not measure model tokens or real-world latency.

A four-case skill exercise exposed two mistakes without guidance. The evaluator proposed further calls after an expired timetable and compared separate predictions as a route check. With the guide and updated tool arguments, a fresh evaluator stopped on expiry, rechecked the onboard leg, avoided promising messages, and withheld a wheelchair-access claim. This small qualitative check changed the available arguments too. It cannot isolate the effect of the skill. The 11 scripted prompt fixtures check deterministic responses and do not measure model tool selection.

The exact planner remains bounded by time, memory and the network layer's four candidate route sets. Say “latest found in this window.” Small fixtures exercise a later feasible train beyond the first three, revised walk timing, shared rides, unavailable data, expired references, missed departures, blocked elevators, stairs, escalators and forbidden transfers. Production-scale latency, agency planner comparisons, real client adoption, provider quotas under load and notification delivery remain unverified.

## Release checks

Run `bun run build`, `bun run test`, `bun run test:apps`, `bun scripts/run-prompt-evals.ts --dry-run` and `bash scripts/run-conformance.sh`. Both conformance reports are required. The fixture build implements the prescribed protocol exercises in an isolated Worker. The release bundle has no diagnostic entry point.

On December 26, 2026, the local build, 1,156 unit and integration tests, 38 Worker tests, 64 Chromium tests and 11 prompt fixtures passed. The separate live-provider test passed against the WMATA rail schedule. Both production and preview dry-runs passed.

| Frozen MCP 2026-07-28 check | Required results |
| --- | --- |
| Isolated diagnostic build | 117 passed, zero failures, two list-change warnings across 37 scenarios. |
| Public catalog build | 78 passed, 29 missing diagnostic fixtures, four warnings. All mapped product checks passed. |

The official score belongs to the diagnostic build. The fixture scenarios include media samples and requests for client sampling, roots and elicitation. The 18-tool production server intentionally omits these exercises. Version 6.3 also gates [optional and pending scenarios](conformance-experiments.md).

## Production verification on December 26, 2026

Cloudflare deployed version `e7880a0e-767d-4556-b80d-7871197402df` from `19db4a4` at 17:47 UTC. The deployment received 100% of traffic. The deployed asset bodies matched all 30 local files, including the existing IndexNow verification response. The video range request returned 206.

The [deep health probe](https://transitmcp.com/health/deep) at 17:50:32 UTC returned HTTP 200 on 6.2.0. All 15 checks passed and all 12 feeds were current. The probe obtained live DC and New York journeys and two scheduled SF journeys. Separate requests to [the public endpoint](https://transitmcp.com/mcp) returned the following results. These observations are time-specific.

| Journey | Open search | Departures with live predictions | Deadline and compact recheck |
| --- | --- | --- | --- |
| Metro Center to Union Station | 3 options, real time | 5 of 6 | Valid, real time |
| SFO to Powell St | 2 options, real time | 6 of 6 | Valid, real time |
| Times Sq to 14 St–Union Sq | 3 options, real time | 5 of 6 | Valid, scheduled basis |

All three deadline calls used a 45-second boarding buffer. All three full itinerary rechecks were valid with real-time evidence. New York reported a stale component in some alert responses. Two BART lines returned zero current vehicle observations. The same regional snapshot returned 14 vehicles on Muni 38, 19 on Muni 14 and six on AC Transit 51B. Empty position results cannot establish that a train is absent.

Modern and legacy tool listings returned 18 read-only tools and no diagnostics. The server card, 3 prompts, 5 resource templates, 3 listed resources, legacy domain, event cursor renewal and byte-identical skill served via HTTPS and MCP passed. The production Transit Board resource rendered the live SFO journey at 320 pixels in the Chromium reference host and its recheck returned a valid live arrival. This checks the reference host, not individual third-party clients. No external notifications were sent.

### Metrobus follow-up in 6.2.1

The full SDK probe found that WMATA NextBus returned HTTP 500 at three active stops. On December 26 at 18:03 UTC, Cloudflare deployed `b1d874c` as version `994449d3-bf5e-4ab0-a082-1d98eb914b0d` to 100% of traffic. The fallback uses fresh, matched WMATA trip updates for ordinary pickups at the exact stop. It leaves NextBus-specific vehicle and trip IDs null. An unmatched observation, stale feed or schedule alone cannot turn an upstream error into a prediction.

The [SDK probe](../scripts/probe-transit.ts) passed all 18 public tools. The 4, 14 and 11 predictions for stops 1001051, 1001068 and 1001061 respectively matched the live departure board by route, direction and time within one minute. In the same minute, the live feeds matched 96 of 96 eligible Metrorail trips, 991 of 991 Metrobus trips and 2,218 of 2,223 SF Bay trips to their published schedules.

The patch passed 1,160 unit and integration tests, 38 Worker tests, 64 Chromium tests, 11 prompt fixtures and both conformance gates with the counts above. Both public tool listings and the published skill passed again. All 30 asset bodies matched the release.
