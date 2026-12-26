# Release and operating plan

The goal is to finish the optional MCP Tasks and pending scenarios, make BART tracking useful without inventing coordinates, and keep SF Bay schedules and open planning current without a manual build or publication. Retain the anonymous synchronous service, keep diagnostic fixtures isolated, and preserve the currently verified timetable until its replacement passes validation.

Release evidence must include the pinned official reports, opt-in task calls and cancellation across requests, a BART check against live 511 data, a real scheduled-workflow run, and open journeys near both ends of the new window. Verify the public release and the existing DC, NYC, skills and Transit Board paths. Report upstream data gaps and any referee skips separately.

The 511 archive is already collected by the regional Worker under its shared request quota. Use that exact archive and the pinned MobilityData verifier. Stage verified immutable files, atomically switch the SF pointer, require a live trip match and public journeys, and restore the prior verified version on failure. Run the validator outside the request-serving Worker. Only a GitHub Actions run on the canonical repository's main branch may access the publisher.

## Operation and recovery

The [workflow](../.github/workflows/sfbay.yml) runs at 02:23, 08:23, 14:23 and 20:23 UTC. It uses a short-lived GitHub identity for the dedicated publisher. No bucket credentials are stored in Actions. The publisher rejects a 511 collector state older than 30 hours. A new archive or fewer than seven days remaining triggers validation, compilation and publication. A forced rebuild also checks the upload of each immutable file type even when every file already exists.

Use `gh workflow run sfbay.yml --ref main` to retry the normal checks. Add `-f rebuild=true` to exercise a full build. For offline diagnosis see [schedule readiness](schedule-readiness.md). Check the upstream archive and validator report on rejection. Review the [existing validator exceptions](../data/sfbay-validator-allowlist.json) before March 5, 2027.

An attempted switch requires the previously read pointer to still be current. The live gate requires at least 20 eligible trips, 95% matching, a fresh public SFO board and SFO to Powell St plans for tomorrow and the final day. The publisher reverts a low match rate and checks every five minutes for a switch unconfirmed after 15 minutes. Confirm rollback by checking the current schedule and public journeys before retrying. A stopped workflow does not disable the publisher's independent timer.

## Release checks on December 26, 2026

The [full workflow run](https://github.com/Aarekaz/transit-mcp/actions/runs/51995398502) verified 3,597 schedule files and 3,595 search files. It published the December 25 through January 7 window and matched 2,221 of 2,223 eligible trips. The existing archive still lacks January trips for seven smaller operators listed in the schedule readiness report.

A [second full build](https://github.com/Aarekaz/transit-mcp/actions/runs/51996018810) exercised all four immutable upload types and confirmed version `61b78261` with 2,245 matches out of 2,248 eligible trips. The [ordinary check](https://github.com/Aarekaz/transit-mcp/actions/runs/51996546994) then skipped the unchanged archive. These runs used manual dispatch of the scheduled workflow. The independent rollback timer was deployed, and the rollback branches were exercised in tests.

The [6.3.0 checks](https://github.com/Aarekaz/transit-mcp/actions/runs/51996168166) and all 15 production health checks passed. Background trips in DC, New York and SF Bay each produced three itineraries. An in-progress trip was cancelled and its ID stopped working after five minutes. A second SFO check caught a case outside the scheduled checks. An observed SamTrans 292 bus hid BART predictions. Version 6.3.1 keeps bus observations alongside train predictions at shared stations.
