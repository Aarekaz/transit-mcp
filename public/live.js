// The same anonymous tools a connected client uses. Only the selected example is requested.
const fromUnionSquare = { coverage: 'nyc', stop: 'Union Square', windowSeconds: 3600, limit: 6 };
export const examples = {
  nyc: {
    destination: 'Grand Central',
    via: ['23 St', '28 St', '33 St'],
    source: 'MTA',
    url: 'https://www.mta.info/',
    zone: 'America/New_York',
    tool: 'get_departures',
    args: { ...fromUnionSquare, toStop: 'Grand Central' },
    empty: 'No live predictions from Union Square to Grand Central are available right now.',
    read: departures,
  },
  dc: {
    source: 'WMATA',
    url: 'https://www.wmata.com/',
    zone: 'America/New_York',
    tool: 'get_station_predictions',
    args: { city: 'dc', stationName: 'D02' },
    empty: 'WMATA has no live arrivals for Smithsonian right now.',
    read: arrivals,
  },
  bay: {
    source: '511 SF Bay',
    url: 'https://511.org/open-data/transit',
    zone: 'America/Los_Angeles',
    tool: 'get_vehicle_status',
    args: { ref: 'tr:sfbay:sf511:route:U0Y6Tg', limit: 8 }, // 511 route SF:N
    empty: '511 has no recent positions for N Judah trains right now.',
    read: positions,
  },
};

// Union Square has several unrelated "28 St" stops nearby. Keep the Lexington Avenue platform explicit.
export const uptown = {
  ...examples.nyc,
  destination: '28 St',
  via: ['23 St'],
  args: { ...fromUnionSquare, toStopRef: 'tr:nyc:mta_subway:stop:NjMz' },
  empty: 'No live predictions from Union Square to 28 St are available right now.',
};
export const downtown = {
  ...examples.nyc,
  destination: 'City Hall',
  via: ['Astor Pl', 'Bleecker St', 'Spring St', 'Canal St'],
  args: { ...fromUnionSquare, toStop: 'Brooklyn Bridge–City Hall' },
  empty: 'No live predictions from Union Square to City Hall are available right now.',
};

export function localTime(date, timeZone, showZone = false) {
  return new Date(date).toLocaleTimeString('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: showZone ? 'short' : undefined,
  });
}

function departures(data, now, example) {
  const direction = example === downtown ? 'downtown' : 'uptown';
  if (data.status !== 'realtime') return [];
  const source = data.sources.find((s) => s.kind === 'trip_updates' && s.feedId === 'mta_subway');
  const updated = Date.parse(source?.producerTimestamp);
  // Same freshness limits as the NYC and SF coverage manifests.
  const expires = updated + 180_000;
  if (!(updated <= now && now < expires)) return [];
  return data.departures
    .flatMap((train) => {
      const depart = Date.parse(train.predictedTime);
      const arrive = Date.parse(train.arrival?.predictedTime);
      if (
        train.status !== 'realtime' ||
        train.feedId !== 'mta_subway' ||
        !['4', '5', '6'].includes(train.routeName) ||
        !(depart > now && arrive > depart)
      )
        return [];
      // A 4 can run local, so use this trip's stop pattern.
      const count = train.arrival.stopSequence - train.stopSequence;
      const service =
        (direction === 'uptown' ? 'Uptown' : 'Downtown') +
        (count === 1 ? ' express' : count === example.via.length + 1 ? ' local' : '');
      const from = localTime(depart, examples.nyc.zone);
      const to = localTime(arrive, examples.nyc.zone);
      return [
        {
          updated,
          expires: Math.min(expires, depart),
          depart,
          arrive,
          badge: train.routeName,
          service,
          count,
          answer: `Take the ${from} ${direction} ${train.routeName} from Union Square. It’s due at ${example.destination} at ${to}.`,
        },
      ];
    })
    .sort((a, b) => (example === downtown ? a.arrive - b.arrive : a.depart - b.depart));
}

const lines = { BL: 'Blue', OR: 'Orange', SV: 'Silver' };
function arrivals(data, now) {
  if (data.station !== 'D02') return [];
  return data.predictions.flatMap((train) => {
    const { line, minutesAway, arrivalStatus, cars } = train;
    if (!Object.hasOwn(lines, line) || !train.destination) return [];
    const destination = /^New\s?Crlton$/i.test(train.destination) ? 'New Carrollton' : train.destination;
    const carCount = Number(cars) > 0 ? `${cars}-car ` : '';
    let state;
    if (arrivalStatus === 'BOARDING') state = 'Boarding';
    else if (arrivalStatus === 'ARRIVING') {
      state = minutesAway > 0 ? `${minutesAway} min` : 'Arriving';
    } else return [];
    const timing =
      minutesAway > 0 && arrivalStatus === 'ARRIVING'
        ? `due in ${minutesAway} minute${minutesAway === 1 ? '' : 's'}`
        : state.toLowerCase();
    // WMATA supplies relative predictions, with no provider timestamp on this tool.
    return [
      {
        cars: Number(cars) || null,
        minutesAway: arrivalStatus === 'ARRIVING' && minutesAway > 0 ? minutesAway : null,
        line: lines[line],
        updated: now,
        expires: now + 45_000,
        badge: line[0],
        label: destination,
        detail: state,
        answer: `The ${carCount}${lines[line]} Line train toward ${destination} is ${timing}.`,
      },
    ];
  });
}

const observations = {
  stopped_at: 'stopped at',
  incoming_at: 'approaching',
  in_transit_to: 'heading toward',
};
function positions(data, now) {
  if (data.status !== 'realtime') return [];
  return data.vehicles
    .flatMap((train) => {
      const { stopName, stopStatus, trainId } = train;
      const updated = Date.parse(train.observedAt);
      const expires = updated + 360_000;
      if (
        train.routeName !== 'N' ||
        !trainId ||
        !stopName ||
        !Object.hasOwn(observations, stopStatus) ||
        !(updated <= now && now < expires)
      )
        return [];
      return [
        {
          updated,
          expires,
          badge: 'N',
          label: stopName,
          observation: observations[stopStatus],
          detail: '#' + trainId,
          answer: `Muni last reported train ${trainId} ${observations[stopStatus]} ${stopName}.`,
        },
      ];
    })
    .sort((a, b) => b.updated - a.updated);
}

export function toolRequest(example) {
  const version = '2026-07-28';
  return {
    method: 'POST',
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': version,
      'Mcp-Method': 'tools/call',
      'Mcp-Name': example.tool,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: example.tool,
        arguments: example.args,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientInfo': { name: 'transit-homepage', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  };
}

export async function fetchReadings(example, signal) {
  const response = await fetch('/mcp', { ...toolRequest(example), signal });
  if (!response.ok) throw new Error('Transit service unreachable');
  const body = await response.text();
  const messages = response.headers.get('content-type')?.includes('text/event-stream')
    ? body
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => JSON.parse(line.slice(5)))
    : [JSON.parse(body)];
  const result = messages.find((message) => message.id === 1)?.result;
  if (result?.isError || !result?.structuredContent) throw new Error('Transit request failed');
  // Allow room for both directions at Smithsonian and both services to City Hall.
  return example
    .read(result.structuredContent, Date.now(), example)
    .slice(0, example === examples.dc || example === downtown ? 6 : 3);
}
