# Schedule readiness

`GET /info` reports transport status and configured features. Read `schedules.regions` there or on `GET /health/deep` for published dates. In MCP, call `find_transit` with no arguments or with a region such as `{"coverage":"dc"}` and read `coverages[].scheduleReadiness`. Only enabled regions expose feed dates.

Each feed has an inclusive `through` date in the region's local calendar. The check stops at the first gap in the compiled window or the publisher's end date. It checks manifest metadata. A trip still needs a matching service calendar, accessible timetable objects and a successful tool result. Use the tool's own status and timestamps for live claims.

| Status | Meaning |
| --- | --- |
| `current` | The schedule covers today and at least two more days. |
| `expiring` | The last covered day is today or tomorrow. Start recovery while the feed still works. |
| `expired` | The published window ended before today. |
| `missing` | No published schedule covers today and no prior horizon could be established. |
| `unknown` | Reading or verifying metadata failed. |

Journey probes run daily at 16:00 and 22:00 UTC, with hourly retries on failure. A version change or restored schedule after a failing check triggers a probe on the next five-minute tick. A report expires after 20 hours. The uptime workflow checks deep health and warns on `expiring` even when the endpoint returns 200. Other unhealthy schedules, failed tool probes, or a missing or stale report return 503. The workflow retries after 60 seconds before reporting an issue. Check `schedules` separately from the last tool probe's `at` and `failures`.

## Recovery

1. **Identify the feed.** Check `wmata` separately from `wmata_bus`. A working bus feed cannot establish rail readiness. A retrieval timestamp alone cannot establish the schedule horizon.
2. **DC and NYC.** Inspect the edge workflow for the affected feed. Check for `schedule_source_check_failed`, `schedule_refresh_gave_up`, a rejected build, or a live matching rollback. The [source policies](../src/transit/gtfs/refresh/policy.ts) check WMATA rail every six hours and target nine future days, subject to publisher dates. Keep the existing validation and rollback checks.
3. **SF Bay.** The 511 archive check stores new archives but leaves compilation offline. Use the same official archive and extracted tables with the matching MobilityData report and system errors report. Use the [partitioned build](../scripts/build-transit-artifact.ts) for `sfbay` and `sf511`. The [documented regional build](sfbay-rollout.md#launch-evidence-2026-10-19-production-sf-dark) used one-hour bands and 12 agency groups. Keep the reviewed [validator exceptions](../data/sfbay-validator-allowlist.json) tied to the inputs that build actually omits. Check report identity, validity and the current service window before publishing.
4. **Check the local build.** Run `bun scripts/check-schedule-readiness.ts <build-directory>`. An optional second argument sets the instant, e.g. `2026-12-27T10:00:00-08:00`. This reads only the local canonical manifest and exits nonzero for any feed needing attention. It cannot verify the individual objects, external validator results or live matching.
5. **Verify recovery after an authorized publication.** Confirm the new dates on deep health and run departures and a journey for the affected feed. During service hours the SF open search from SFO to Powell St must produce an itinerary. A successful guided retry appears separately and leaves a failed open search visible.
