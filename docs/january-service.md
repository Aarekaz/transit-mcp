# January 2027 service and protocol release

The release must restore January 1–7 schedules for the seven affected 511 operators, preserve December and documented exceptions, and keep test-only MCP features out of production. The frozen referee must exercise the 62 previously failing paths successfully, and the native public catalog must have its own verification. Preserve an unmodified bare audit so a passing fixture run cannot be mistaken for a public catalog score.

## Schedule evidence

Treat the [regional 511 download](https://511.org/open-data/transit) as the base. The December 26 download has no trips for seven operators during January 1–7. Six calendars end in December. Emery Go-Round removes January 1 and has no regular service dates for the rest of that week. The November 2027 end on a special holiday calendar does not cover ordinary service.

Use the operators' public timetables only for the reviewed dates. Keep restricted services out of general routing. Do not overwrite a revised agency feed or treat an unknown holiday as a suspension. Validate the exact supplemented archive, prove the number of trips on each day and check public departures and journey planning for every affected operator. Verify the production version, scheduled health, public catalog isolation, real prompt completions, Tasks, rider skill, app and three-region behavior.

## Timetable sources reviewed on December 26

The [calendar supplement](../scripts/supplement-sfbay.py) applies only to the operator versions reviewed in the 511 archive beginning `11221335`. A changed agency version or native service on the affected dates takes precedence. The build validates the resulting ZIP with MobilityData 8.0.1 before compiling. It records both the downloaded and validated archive digests. The operator-specific trip counts are checked on the actual timetable files before any upload.

| Agency | Jan 1 | Jan 2 | Jan 3 | Jan 4–7 each | Basis |
| --- | ---: | ---: | ---: | ---: | --- |
| AF · Angel Island Tiburon Ferry | 7 | 7 | 7 | 0 | [January timetable](https://angelislandferry.com/schedule). The 15:00 outbound is for campers only. The 15:20 return is public. No regular service Jan 4–7. |
| EE · Emery Express | 0 | 0 | 0 | 16 | [Weekday and holiday rules](https://liveattheemery.com/p/transportation/) and [ETMA loop schedule, page 18](https://emerygoround.com/files/ETMA-Shuttle-Operations-and-Maintenance-RFP.pdf#page=18). Intermediate times come from 511. |
| EM · Emery Go-Round | 0 | 44 | 31 | 133 | [Regular service](https://emerygoround.com/standard-service/) and [agency GTFS](https://emerygoround.com/data/emerygoround-ca-us.zip). Preserve the New Year's exclusion. The post-Thanksgiving calendar is not a normal Friday template. |
| GP · Golden Gate Park Shuttle | 71 | 71 | 71 | 32 | [Daily service and holiday hours](https://www.sfrecpark.org/1617/Golden-Gate-Park-Free-Shuttle) and [published times](https://www.sfrecpark.org/DocumentCenter/View/23565/GGP-Shuttle-Schedule-Update-324). Inbound weekday stops 1–8 follow the PDF one minute earlier than the older data. |
| TF · Treasure Island Ferry | Unknown | 26 | 26 | 28 | [Operator timetable](https://www.tisf.com/ferry). Use eight-minute crossings including the 20:05 weekend departure from Gate B. No Jan 1 sailing is confirmed. Check with the operator. |
| VC · Vacaville City Coach | 0 | 101 | 0 | 158 | [City Coach hours and holidays](https://citycoach.com/find-your-route/) and [agency GTFS](https://myride.citycoach.com/GTFS/google_transit.zip). Routes 4–6 on Saturday. Routes 2–6 Monday through Thursday. |
| VN · Vine Transit | 0 | 176 | 52 | 279 | [Holidays](https://vinetransit.com/holidays/), [agency GTFS](https://gtfs.vinetransit.cadavl.com/NVTA/GTFS/GTFS_NVTA.zip) and [next changes Jan 10](https://vinetransit.com/schedule-change-sunday-january-10-2027/). Only 10 and 11 on Sunday. |

Only AF published a January-specific calendar. The other six use current recurring service rules with the corresponding published stop patterns and holiday exceptions. These are scheduled trips. No realtime status is inferred. The reviewed week ends January 7. Later dates require new agency data or a separate review.

For Vine, the [school trippers](https://vinetransit.com/route/american-canyon-transit/) are omitted during the [district break](https://resources.finalsite.net/images/v1701978069/nvusdk12caus/rrg3rf38jtbrvakubxj7/2026-2027StudentCalendar.pdf). This is an unconfirmed service, not a cancellation notice. The [Route 29 timetable](https://vinetransit.com/wp-content/uploads/2026/08/Route-29-Map-Timetable.pdf) makes American Canyon Post Office and Imola Park & Ride drop-off only on six northbound weekday afternoon runs. Published GTFS stop times govern ordinary bus trips where printed times differ.

The original archive remains immutable. Trips with changes to times or boarding eligibility use distinct January-only identifiers. Their former identifiers cannot supply live predictions for these trips. Existing December trips and all other operators retain their published service dates. The local build verified 3,274 additional trips across 3,597 timetable and 3,595 search files. The operator counts above exclude restricted trips.

Run `python3 -B tests/sfbay_supplement_test.py` and follow [SF publication and rollback](sf-automation.md) to reproduce the checks. The first run on an existing source needs a forced build. After that the normal source comparison uses the original archive digest.
