-- Run on demand. Tags without a referrer are reported separately.
WITH periods(period, start, stop) AS (
  VALUES ('last_7_days', date('now', '-7 days'), date('now')),
         ('today_partial', date('now'), date('now', '+1 day'))
), totals(day, signal, search, ai, search_tag, ai_tag, other, unknown) AS (
  SELECT day, 'activated', search_activated, ai_activated, search_tag_activated, ai_tag_activated,
         other_activated, unknown_activated FROM web_totals
  UNION ALL
  SELECT day, 'navigation_only', search_navigation, ai_navigation, search_tag_navigation, ai_tag_navigation,
         other_navigation, unknown_navigation FROM web_totals
  UNION ALL
  SELECT day, 'uncertain', search_uncertain, ai_uncertain, search_tag_uncertain, ai_tag_uncertain,
         other_uncertain, unknown_uncertain FROM web_totals
)
SELECT period, start, date(stop, '-1 day') AS end_inclusive,
       MIN(day) AS first_count, MAX(day) AS last_count, COUNT(day) AS days_with_counts,
       signal, SUM(search) AS search,
       SUM(ai) AS ai, SUM(search_tag) AS search_tag, SUM(ai_tag) AS ai_tag,
       SUM(other) AS other, SUM(unknown) AS unknown
FROM periods JOIN totals ON day >= start AND day < stop
GROUP BY period, start, stop, signal ORDER BY start, signal;
