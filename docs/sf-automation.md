# Release and operating plan

The goal is to finish the optional MCP Tasks and pending scenarios, make BART tracking useful without inventing coordinates, and keep SF Bay schedules and open planning current without a manual build or publication. Retain the anonymous synchronous service, keep diagnostic fixtures isolated, and preserve the currently verified timetable until its replacement passes validation.

Release evidence must include the pinned official reports, opt-in task calls and cancellation across requests, a BART check against live 511 data, a real scheduled-workflow run, and open journeys near both ends of the new window. Verify the public release and the existing DC, NYC, skills and Transit Board paths. Report upstream data gaps and any referee skips separately.

The 511 archive is already collected by the regional Worker under its shared request quota. Use that exact archive and the pinned MobilityData verifier. Stage verified immutable files, atomically switch the SF pointer, require a live trip match and public journeys, and restore the prior verified version on failure. Run the validator outside the request-serving Worker. Only a GitHub Actions run on the canonical repository's main branch may access the publisher.
