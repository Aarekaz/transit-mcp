import { button, element, emptyState } from '../dom';
import { tripCheck, type CheckTrip, type Trip, type TripPlan, type TripProgress } from '../trip';

type Step = Trip['steps'][number];

const explanations: Record<string, string> = {
  ACCESSIBILITY_UNAVAILABLE: 'No current elevator report',
  ENDPOINT_NOT_STEP_FREE: 'No step-free platform at one or both ends',
  PLANNING_UNAVAILABLE: 'Full journey search unavailable here',
  SCOPE_LIMIT_EXCEEDED: 'Try a more specific stop or line',
  SCHEDULE_EXPIRED: 'The published schedule has expired',
  REALTIME_STALE: 'Live updates are out of date',
  REALTIME_UNAVAILABLE: 'Live updates unavailable',
  SCHEDULE_REALTIME_MISMATCH: 'Live updates disagree with the timetable',
  VALIDATOR_REJECTED: 'Trip could not be verified',
};

function reasons(codes: string[]): string {
  return codes.map(code => Object.hasOwn(explanations, code)
    ? explanations[code]
    : code.replaceAll('_', ' ').toLowerCase()).join(' · ');
}

// Keep the service clock encoded by plan_trip, even when the host is in another time zone.
function zone(iso: string): string {
  return iso.endsWith('Z') ? 'UTC' : 'UTC' + iso.slice(-6);
}

function day(iso: string): string {
  return new Date(iso.slice(0, 10)).toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric',
  });
}

function clock(iso: string, base: string): string {
  const date = iso.slice(0, 10) === base.slice(0, 10) ? '' : day(iso) + ' ';
  const offset = zone(iso) === zone(base) ? '' : ' ' + zone(iso);
  return date + iso.slice(11, 16) + offset;
}

function interval(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return [minutes && minutes + ' min', remainder && remainder + ' sec'].filter(Boolean).join(' ') || '0 sec';
}

function snapshot(plan: TripPlan, base: string): HTMLElement {
  const ages = (plan.sources ?? []).flatMap(source =>
    source.kind === 'trip_updates' && source.ageSeconds != null ? [Math.ceil(source.ageSeconds)] : []);
  const oldest = ages.length ? 'Trip updates up to ' + interval(Math.max(...ages)) + ' old' : '';
  return summary([
    'As of ' + clock(plan.asOf, base), oldest, ...(plan.attribution ?? []).map(item => item.text),
  ].filter(Boolean).join(' · '));
}

function summary(text: string): HTMLElement {
  return element('p', { className: 'board-status', text });
}

function evidence(status: string): string {
  return status === 'realtime' ? 'Live updates' : status === 'scheduled_only' ? 'Schedule only' : 'Updates unavailable';
}

function endpoints(trip: Trip): string {
  const from = trip.reading?.origin || trip.steps[0]?.fromName || 'Starting point';
  const to = trip.reading?.destination || trip.steps.at(-1)?.toName || 'Destination';
  return `${from} → ${to}`;
}

function option(trip: Trip, index: number, base: string, showEndpoints: boolean): HTMLElement[] {
  const times = clock(trip.departureTime, base) + ' → ' + clock(trip.arrivalTime, base);
  const minutes = Math.ceil((Date.parse(trip.arrivalTime) - Date.parse(trip.departureTime)) / 60_000);
  const lines = trip.steps.flatMap(step => step.kind === 'ride' ? [step.routeName || step.mode] : []);
  const walking = trip.walkingMetres > 0 ? `${Math.round(trip.walkingMetres)} m walk` : 'No walking';
  const tightest = trip.boardings?.length ? Math.min(...trip.boardings.map(b => b.marginSeconds)) : undefined;
  const margin = tightest === undefined ? '' : `${interval(Math.abs(tightest))} ${tightest < 0 ? 'short' : 'margin'}`;
  const changes = trip.transfers === 0 ? 'Direct' : `${trip.transfers} transfer${trip.transfers === 1 ? '' : 's'}`;
  return [
    element('span', { className: 'trip-number', text: String(index + 1) }),
    element('span', { className: 'trip-option-body' }, [
      ...(showEndpoints ? [element('strong', { text: endpoints(trip) })] : []),
      element('span', { className: 'trip-option-time' }, [
        element('strong', { text: times }),
        element('span', { text: `${minutes} min` }),
      ]),
      element('span', { text: [...lines, changes, walking, margin].filter(Boolean).join(' · ') }),
    ]),
    element('span', { className: 'trip-evidence', text: evidence(trip.status) }),
  ];
}

function stepRow(step: Step, base: string): HTMLElement {
  const route = step.kind === 'ride'
    ? (step.routeName || step.mode) + (step.headsign ? ' toward ' + step.headsign : '')
    : `Walk ${Math.round(step.distanceMetres)} m` + (step.throughStation ? ' via station' : '');
  const note = step.kind === 'ride' ? evidence(step.status) : step.minutes ? `About ${step.minutes} min` : 'Under 1 min';
  return element('li', { className: 'trip-step' }, [
    element('time', { text: clock(step.departureTime, base), attributes: { datetime: step.departureTime } }),
    element('div', { className: 'trip-instructions' }, [
      element('strong', { text: route }),
      element('span', { text: `${step.fromName || 'Starting point'} → ${step.toName || 'Destination'}` }),
      summary(`Arrive ${clock(step.arrivalTime, base)} · ${note}`),
    ]),
  ]);
}

function directions(trip: Trip, base: string, check?: CheckTrip): HTMLElement {
  const fallback = 'Trip check unavailable here. Ask in the conversation to recheck this option.';
  const progress = element('select', {
    className: 'filter-control', attributes: { 'aria-label': 'Journey progress' },
  }, [element('option', { text: 'Before departure', attributes: { value: '' } })]);
  const positions: TripProgress[] = [{ stage: 'not_started' }];
  const addPosition = (text: string, position: TripProgress) => {
    positions.push(position);
    progress.append(element('option', { text, attributes: { value: String(positions.length - 1) } }));
  };
  const timeline = element('ol', { className: 'trip-timeline' });
  // Display steps merge walks. Match rides by order, never by the step's position.
  const rides = trip.legs?.flatMap((leg, i) => leg.kind === 'transit' ? [i] : [])
    ?? trip.boardings?.map(boarding => boarding.legIndex) ?? [];
  // A through-service continuation can have a ride step without a new boarding.
  // Without exact legs, offer only the whole-trip check when that mapping is ambiguous.
  if (rides.length !== trip.steps.filter(step => step.kind === 'ride').length) rides.length = 0;
  for (const step of trip.steps) {
    const row = stepRow(step, base);
    timeline.append(row);
    if (step.kind !== 'ride') continue;
    const legIndex = rides.shift();
    if (legIndex === undefined) continue;
    const boarding = trip.boardings?.find(item => item.legIndex === legIndex);
    const line = step.routeName || step.mode;
    if (boarding && step.fromName) {
      addPosition(`At ${step.fromName} for ${line}`, { stage: 'at_stop', legIndex });
    }
    addPosition(`On ${line} from ${step.fromName || clock(step.departureTime, base)}`, { stage: 'on_board', legIndex });
    if (!boarding) continue;
    const { marginSeconds, boardBy, walkVerified, sharedWith } = boarding;
    const margin = marginSeconds === 0 ? 'No extra time'
      : interval(Math.abs(marginSeconds)) + (marginSeconds < 0 ? ' short' : ' to spare');
    const buffer = `Board by ${clock(boardBy, base)} · ${margin}`;
    const shared = sharedWith.length ? (sharedWith.length === 1 ? 'Also in option ' : 'Also in options ') + sharedWith.join(', ') : '';
    row.lastElementChild?.append(summary([buffer, !walkVerified && 'Walk unverified', shared].filter(Boolean).join(' · ')));
  }
  if (!check || (!trip.recheckRef && !trip.legs?.length)) {
    return element('div', { className: 'trip-detail' }, [timeline, summary(fallback)]);
  }
  const response = element('p', {
    className: 'trip-response', attributes: { role: 'status', 'aria-atomic': 'true' },
  });
  progress.addEventListener('change', () => { response.textContent = ''; });
  const submit = button('Recheck trip', 'board-action', async () => {
    const position = positions[progress.selectedIndex];
    if (!position || submit.disabled) return;
    submit.disabled = progress.disabled = true;
    response.textContent = 'Checking this trip…';
    try {
      const result = tripCheck.safeParse(await check(trip, position));
      if (!result.success) {
        response.textContent = fallback;
        return;
      }
      const { asOf, status, recheck } = result.data;
      const outcome = { valid: 'Trip still works', invalid: 'Trip no longer works', unknown: 'Trip unconfirmed' };
      const action = {
        continue: 'Continue as planned', replan: 'Ask for another route',
        verify_access: 'Verify elevator access', check_later: 'Check again later',
      };
      response.textContent = [
        outcome[recheck.outcome], reasons(recheck.reasons), action[recheck.nextAction],
        recheck.arrivalTime && 'Arrival ' + clock(recheck.arrivalTime, base),
        evidence(recheck.basis ?? status), 'Checked ' + clock(asOf, base),
      ].filter(Boolean).join(' · ');
    } catch {
      response.textContent = fallback;
    } finally {
      submit.disabled = progress.disabled = false;
    }
  });
  return element('div', { className: 'trip-detail' }, [
    timeline, element('div', { className: 'trip-check' }, [progress, submit]), response,
  ]);
}

export function renderTripPlan(plan: TripPlan, check?: CheckTrip): HTMLElement {
  const view = element('section', {
    className: 'transit-view trip-view', attributes: { 'data-view': 'trip-plan' },
  });
  const first = plan.itineraries[0];
  const base = first?.departureTime ?? plan.asOf;
  const differentPlaces = first && plan.itineraries.some(trip => endpoints(trip) !== endpoints(first));
  view.append(element('header', { className: 'board-header' }, [
    element('p', { className: 'board-kicker', text: `Transit MCP · ${day(base)} · ${zone(base)}` }),
    element('h1', { text: first && !differentPlaces ? endpoints(first) : 'Trip options' }),
  ]));
  if (plan.notice) view.append(summary(plan.notice));
  if (plan.reasons.length) view.append(summary(reasons(plan.reasons)));
  if (!first) {
    view.append(emptyState('No verified trip found.'));
    const lines = plan.routeHints?.direct.map(route => route.name).join(', ');
    if (plan.nextAction === 'retry_with_routes' && !plan.reasons.includes('SCHEDULE_EXPIRED')) {
      view.append(summary(lines ? `Ask to check ${lines}. Departures are unconfirmed.`
        : 'Ask to try the suggested lines near the start and destination.'));
    }
    view.append(snapshot(plan, base));
    return view;
  }

  const options = element('div', {
    className: 'trip-options', attributes: { role: 'group', 'aria-label': 'Trip options' },
  });
  const detail = element('section', { attributes: { id: 'trip-detail' } });
  const choose = (trip: Trip, index: number) => {
    if (options.children[index]?.getAttribute('aria-pressed') === 'true') return;
    Array.from(options.children).forEach((child, i) => child.setAttribute('aria-pressed', String(i === index)));
    const conditions = [
      trip.accessibility === 'step_free' && 'Step-free platform check only',
      trip.accessEvidence === 'unverified_walk' && 'Verify the walking route',
      trip.leaveBy && 'Leave by ' + clock(trip.leaveBy, base),
      trip.arriveBy && 'Arrive by ' + clock(trip.arriveBy, base),
    ].filter(Boolean).join(' · ');
    detail.replaceChildren(
      element('h2', { text: `Option ${index + 1} · Directions` }),
      ...(conditions ? [summary(conditions)] : []),
      directions(trip, base, check),
    );
  };
  plan.itineraries.forEach((trip, index) => {
    const choice = button('', 'trip-option', () => choose(trip, index));
    choice.setAttribute('aria-controls', 'trip-detail');
    choice.append(...option(trip, index, base, !!differentPlaces));
    options.append(choice);
  });
  choose(first, 0);
  view.append(options, detail, snapshot(plan, base));
  return view;
}
