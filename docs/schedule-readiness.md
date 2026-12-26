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
3. **SF Bay.** The [automated 511 workflow](sf-automation.md) uses archives collected by the regional Worker. The manual checks below are available for recovery. Use the same official archive and extracted tables with the matching MobilityData report and system errors report. Use the [partitioned build](../scripts/build-transit-artifact.ts) for `sfbay` and `sf511`. The [documented regional build](sfbay-rollout.md#launch-evidence-2026-10-19-production-sf-dark) used one-hour bands and 12 agency groups. Keep the reviewed [validator exceptions](../data/sfbay-validator-allowlist.json) tied to the inputs that build actually omits. Check report identity, validity and the current service window before publishing.
4. **Check the local build.** Run `bun scripts/check-schedule-readiness.ts <build-directory>`. An optional second argument sets the instant, e.g. `2026-12-27T10:00:00-08:00`. This reads only the local canonical manifest and exits nonzero for any feed needing attention. It cannot verify the individual objects, external validator results or live matching.
5. **Verify recovery after an authorized publication.** Confirm the new dates on deep health and run departures and a journey for the affected feed. During service hours the SF open search from SFO to Powell St must produce an itinerary. A successful guided retry appears separately and leaves a failed open search visible.

## December 26 recovery and renewal

WMATA removed the temporary SHUTTLE route. A seven-to-six route change now passes only when all six named rail lines still have usable trips on present or future dates. The ordinary stop, service-volume and live matching checks remain. The guarded DC refresh passed its live check. Metrobus retained its own schedule. A later poll matched 95 of 96 eligible rail trips. Rail runs through January 1 and bus through January 2.

The December 22 LIRR build rejected a zero-trip December 21. A new run on December 26 passed the original guard and live check, extending service through January 2. A completed rejection can be reconsidered once per later day when no more than two days of the published window remain.

The SF Bay archive collected December 26 at 13:40 UTC produced 3,595 timetable files and both search indexes. The 716 compact files for December 25–27 were prebuilt using the same planner encoder. The pointer was changed only after verifying the uploaded bytes and retaining the previous version. A poll matched 2,174 of 2,177 eligible trips. A second build from the stored archive reproduced all 3,597 object descriptors. The regional build covers December 25 through January 7.

The [January review](january-service.md) documents the dated remedies and remaining exceptions. Seven operators had trips in the December window and none in the January 1–7 calendars in this archive. These are Angel Island Tiburon Ferry, Emery Express, Emery Go-Round, San Francisco Recreation and Parks, Treasure Island Ferry, Vacaville City Coach and VINE Transit. An empty calendar alone cannot establish a service suspension.

An additional production check on December 26 found that the January 1 SFO departure board worked while open planning required a route hint. The three-day job had left the later search files unbuilt. We built and verified the remaining 2,879 files for December 28 through January 7 against the published timetable. Repeating the open SFO to Powell St search returned three scheduled options on January 1 and three on January 7. Metro Center to Union Station in DC returned three on January 1. None of those calls needed route hints. The 6.2.2 change below covers future refreshes.

### Automatic 511 publication

The [scheduled workflow](../.github/workflows/sfbay.yml) checks the collected archive every six hours. It rebuilds when the source changes or fewer than seven days remain. The runner validates and stages the full schedule and search index before the switch. The publisher requires fresh 511 trip matches, and the runner verifies public journeys at both ends of the window. See [operation and recovery](sf-automation.md).

### Manual 511 diagnosis

Run from the repository root with Bun, Node, Java, authenticated Wrangler and the [MobilityData 8.0.1 CLI jar](https://github.com/MobilityData/gtfs-validator/releases/tag/v8.0.1). The script checks the pinned jar digest, reads the archive already collected by the Worker and validates that exact input in US mode. It compiles yesterday through 12 days ahead in Pacific time, checks the manifest and prints a private local build directory. It makes no production changes.

```sh
bun scripts/prepare-sfbay.ts /path/to/gtfs-validator-8.0.1-cli.jar
bun scripts/publish-transit-artifact.ts "$build" transit-mcp-artifacts --remote --dry-run
```

Set `build` to the printed output directory for the second command. Inspect any validator changes and service gaps before publishing. The 311 exception applies only to the verified SF agency phone field. Review the allowlist before March 5, 2027. Keep the existing publication and rollback checks. The scheduled job validates and publishes the archive automatically. Only a failed guard or expired validator exception needs attention. If files are missing after manual publication, the Worker can also rebuild up to 120 missing compact files per coverage per tick. As of 6.2.2, SF Bay builds today and yesterday first, then every future date through the published window. The DC and NYC jobs retain their three-day scope. A cold 3,595-file build takes at least 30 five-minute ticks. Check open journeys both today and near the end of the window, along with fresh trip matching. A departure board can work before open trip planning is ready.
