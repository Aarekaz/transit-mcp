// These are scripted questions. All train facts in the answers come from one
// reading of the board, held steady while the rider weighs the alternatives.
import { examples, localTime, uptown, downtown } from './live.js';

export const cities = {
  nyc: {
    station: '14 St–Union Sq',
    routes: ['4', '5', '6'],
    riders: [
      ['Maya', 'Grand Central', 'Can I make my connection?'],
      ['Eli', '28 St', 'Coffee before daycare pickup?'],
      ['Jo', 'City Hall', 'Which train gets me to City Hall first?'],
      ['Ana & Kit', 'Visiting NYC', 'Time for a photo on the way?'],
    ],
  },
  dc: {
    station: 'Smithsonian',
    routes: ['B', 'O', 'S'],
    riders: [
      ['Sam', 'After work', 'Can I catch it in a 4 min walk?'],
      ['Nina', 'With a stroller', 'Is a longer train coming?'],
      ['Ben', 'Meeting friends', 'Can we catch the same train?'],
      ['Ana & Kit', 'DC tourists', 'Right line, wrong direction?'],
    ],
  },
  bay: {
    station: 'N Judah',
    routes: ['N'],
    riders: [
      ['Zoe', 'Heading home', 'Which N is near my friend?'],
      ['Kai', 'Picking up my sister', 'Is her train there yet?'],
      ['Leo', 'Late for work', 'Train stuck or old location?'],
      ['Ana & Kit', 'First time in SF', 'Where should we meet up?'],
    ],
  },
};

export function feedFor(city, person) {
  if (city !== 'nyc') return examples[city];
  return [examples.nyc, uptown, downtown][person] || examples.nyc;
}

// Recorded agency observations stay separate from the live board.
function replay(city, person, race) {
  // The Dec 26 MTA reading includes the 5 and a later departure.
  // The optional race uses its own matched Dec 12 pair.
  if (city === 'nyc' && person === 2 && !race) {
    return [
      ['5', 1798302487000, 1798302757000, 1],
      ['5', 1798302567000, 1798302837000, 1],
      ['4', 1798302690000, 1798302960000, 1],
      ['6', 1798302597000, 1798303047000, 5],
      ['6', 1798302887000, 1798303337000, 5],
      ['4', 1798303201000, 1798303471000, 1],
    ].map(([badge, depart, arrive, count]) => ({ badge, depart, arrive, count, updated: 1798302287000 }));
  }
  if (city === 'nyc') {
    const rows = [
      [
        ['4', '1:29:57', '1:33:57', 1],
        ['6', '1:32:30', '1:38:30', 4],
        ['5', '1:32:33', '1:36:33', 1],
      ],
      [
        ['6', '1:32:30', '1:35:30', 2],
        ['6', '1:40:30', '1:43:30', 2],
      ],
      [
        ['4', '1:29:49', '1:34:19', 1],
        ['6', '1:28:09', '1:35:39', 5],
      ],
    ];
    const pm = (time) => Date.parse('2026-12-12T13' + time.slice(1) + '-05:00');
    return rows[person === 3 ? 0 : person].map(([badge, out, end, count]) => ({
      badge,
      count,
      depart: pm(out),
      arrive: pm(end),
      updated: pm('1:25:00'),
    }));
  }
  if (city === 'dc') {
    return [
      ['Blue', 'Franconia-Springfield', 6, 'Boarding', null],
      ['Silver', 'New Carrollton', 6, '1 min', 1],
      ['Orange', 'Vienna/Fairfax-GMU', 8, '2 min', 2],
      ['Blue', 'Downtown Largo', 6, '5 min', 5],
      ['Orange', 'New Carrollton', 8, '8 min', 8],
      ['Silver', 'Ashburn', 8, '9 min', 9],
    ].map(([line, label, cars, detail, minutesAway = null]) => ({
      minutesAway,
      line,
      label,
      cars,
      detail,
      badge: line[0],
      updated: Date.parse('2026-12-12T20:39:20.288Z'),
    }));
  }
  return [
    ['#2017', '9th Ave & Irving St', 'heading toward'],
    ['#2075', 'King St & 4th St', 'heading toward'],
    ['#2077', 'Carl St & Hillway Ave', 'stopped at'],
  ].map(([detail, label, observation]) => ({
    badge: 'N',
    detail,
    label,
    observation,
    updated: Date.parse('2026-12-12T18:40:49Z'),
  }));
}

function duration(ms) {
  const total = Math.round(Math.abs(ms) / 1000);
  const min = Math.floor(total / 60),
    sec = total % 60;
  return [min && min + ' min', (sec || !min) && sec + ' sec'].filter(Boolean).join(' ');
}

function subwayStory(person, rows, started, race) {
  const example = feedFor('nyc', person);
  const clock = (stamp) => new Date(stamp).toLocaleTimeString('en-US', { timeZone: example.zone });
  const time = (stamp) => localTime(stamp, example.zone);
  // A later express can beat the first train on the board. Keep the board
  // itself in departure order and compare the trips on this rider’s clock.
  const byArrival = [...rows].sort((a, b) => a.arrive - b.arrive || a.depart - b.depart);
  const first = person === 0 || person === 2 ? byArrival[0] : rows[0];
  const coffee = byArrival.find((train) => train.depart > started + 5 * 60000);
  let second = rows.find((train) => train !== first);
  if (person === 0) second = byArrival.find((train) => train.depart > first.depart) || second;
  if (person === 1 && coffee && coffee !== first) second = coffee;
  // Use the same predictions for both decisions. A later departure may still arrive first.
  if (person === 2 && !race) second = byArrival.find((train) => train.badge !== first.badge) || second;
  if (person === 3) second = byArrival.find((train) => train.depart > first.depart);
  const options = [first, second].filter(Boolean).map((row, i) => {
    const { badge: n, depart, arrive, count } = row;
    const out = clock(depart),
      end = clock(arrive);
    const base = {
      n,
      out,
      in: end,
      row,
      service: count === 1 ? 'EXPRESS' : count === example.via.length + 1 ? 'LOCAL' : 'SUBWAY',
    };
    if (person === 3) {
      const express = count === 1;
      return {
        ...base,
        q: i
          ? 'What if we stop for photos?'
          : 'We’re visiting. Can we get to Grand Central without changing trains?',
        text:
          'Yes. The uptown ' +
          n +
          ' leaves Union Square at ' +
          out +
          ' and reaches Grand Central at ' +
          end +
          '. ' +
          (i
            ? 'That gives you ' + duration(depart - first.depart) + ' more for photos.'
            : 'Stay on the same train.'),
        tip: i
          ? duration(depart - first.depart) + ' more for photos. Take the ' + n + ' at ' + time(depart) + '.'
          : 'Uptown ' + n + ' at ' + time(depart) + '. No transfer needed.',
        ask: 'Do we need to count stops or is it next?',
        reply: express
          ? 'Grand Central is the next stop.'
          : (count > 1 ? count + ' stops. ' : '') + 'Look for Grand Central–42 St at ' + time(arrive) + '.',
        end: 'Grand Central. One more photo?',
        prompt: i ? 'Skip the photos' : 'Stop for photos?',
      };
    }
    if (person === 0 || person === 1) {
      // Deadlines and walking times are supplied by the fictional rider.
      const connection = person === 0;
      const walk = connection ? 6 : 4;
      const now = Math.floor(started / 60000);
      const targetMinute = connection ? now + 18 : Math.round((now + 15) / 5) * 5;
      const deadline = targetMinute * 60000;
      const target = time(deadline);
      const margin = (minutes, train = row, brief = false) => {
        const spare = deadline - train.arrive - minutes * 60000;
        if (!spare) return 'you’d arrive right on time, with no buffer';
        const amount =
          brief && Math.abs(spare) >= 60000
            ? 'about ' + Math.round(Math.abs(spare) / 60000) + ' min'
            : duration(spare);
        return spare < 0 ? 'you’d be ' + amount + ' late' : 'you’d have ' + amount + ' to spare';
      };
      const result = margin(walk);
      const earlier = second && second.depart <= first.depart;
      let q, prompt;
      if (connection) {
        q = 'My train leaves Grand Central at ' + target + '. I need 6 min to change. Can I make it?';
        if (i)
          q = earlier
            ? 'What if I take the ' + n + ' at ' + time(depart) + ' instead?'
            : 'I missed the ' + first.badge + '. Can I still make the ' + target + '?';
        prompt = earlier ? 'Compare departures' : 'What if I miss it?';
      } else {
        q = i
          ? 'If I miss that train, can I still make pickup at ' + target + '?'
          : 'Daycare pickup is at ' + target + ', a 4 min walk from 28 St. When should I leave?';
        prompt = 'What if I miss it?';
      }
      const coffeeBreak = !connection && !i;
      let reply = 'With ' + (walk + 2) + ' minutes to walk, ' + margin(walk + 2) + '.';
      if (coffeeBreak)
        reply = coffee
          ? 'On the ' + coffee.badge + ' at ' + clock(coffee.depart) + ', ' + margin(walk, coffee) + '.'
          : 'I don’t see a departure after that break on this board.';
      return {
        ...base,
        q,
        demo: connection && {
          q: 'Can I make my connection at Grand Central?',
          tip:
            arrive + walk * 60000 <= deadline
              ? 'Yes, if you take the uptown ' + n + '.'
              : 'Even the ' + n + ' gets in too late.',
          ask: 'What if my suitcase slows me down?',
          reply:
            arrive + (walk + 2) * 60000 <= deadline
              ? 'You’ve got a little room to spare.'
              : 'That would cut it too close.',
        },
        tip: 'On the ' + n + ' at ' + time(depart) + ', ' + margin(walk, row, true) + '.',
        text:
          'The uptown ' +
          n +
          ' leaves Union Square at ' +
          out +
          ' and reaches ' +
          example.destination +
          ' at ' +
          end +
          '. After a ' +
          walk +
          '-minute walk, ' +
          result +
          '.',
        end: 'After the walk, ' + result + '.',
        ask: coffeeBreak
          ? 'Do I have 5 minutes to grab coffee?'
          : connection
            ? 'With my suitcase, what if it takes 8 minutes?'
            : 'What if the walk takes 6 minutes?',
        reply,
        prompt: i ? 'Back to the first choice' : prompt,
      };
    }
    const other = i ? first : second;
    const diff = other && Math.abs(arrive - other.arrive);
    const later = other && depart > other.depart;
    const lead = !diff
      ? 'Both are due at the same time.'
      : 'You’d arrive ' + duration(diff) + (i ? ' later.' : ' earlier.');
    const delay = diff >= 60_000 ? 'about ' + Math.round(diff / 60_000) + ' min' : duration(diff);
    const change = i === 1;
    const advice = change
      ? diff
        ? 'The ' + n + ' gets there ' + delay + ' later.'
        : 'Both get there at the same time.'
      : (later ? 'Wait for the ' : 'Take the ') +
        n +
        '.' +
        (other && other.badge !== n && diff
          ? ' It ' + (i ? 'trails' : 'beats') + ' the ' + other.badge + ' by ' + delay + '.'
          : other && !diff
            ? ' Both arrive together.'
            : '');
    return {
      ...base,
      demo: {
        q: change
          ? first.badge === n
            ? 'What about the other ' + n + '?'
            : 'What about the ' + n + '?'
          : cities.nyc.riders[2][2],
        tip: advice,
        ask: 'How many stops to City Hall?',
        reply: count === 1 ? 'It’s the next stop.' : count + ' stops. Get off at Brooklyn Bridge–City Hall.',
        prompt: other && other.badge !== n ? 'What about the ' + other.badge + '?' : 'The other train?',
      },
      q: i
        ? 'What if I take the ' + n + ' at ' + time(depart) + ' instead?'
        : later && other.badge !== n
          ? 'The ' + other.badge + ' leaves first. Is it faster to wait for the ' + n + '?'
          : 'I’m late for work. Which train gets to City Hall first?',
      text:
        'The downtown ' +
        n +
        ' leaves at ' +
        out +
        ' and gets to City Hall at ' +
        end +
        '.' +
        (other ? ' The ' + other.badge + ' leaves at ' + clock(other.depart) + '. ' + lead : ''),
      tip: i
        ? (count === 1 ? 'The express' : base.service === 'LOCAL' ? 'The local' : 'The ' + n) +
          ' gets there at ' +
          end +
          '.'
        : (later ? 'Wait for the ' : 'Take the ') +
          n +
          ' at ' +
          time(depart) +
          '. ' +
          (other ? lead : 'City Hall at ' + time(arrive) + '.'),
      end: other ? lead : 'City Hall at ' + time(arrive) + '.',
      ask: other ? 'How much time does that actually save?' : 'How long is the ride?',
      reply: other
        ? diff
          ? 'The ' + first.badge + ' at ' + time(first.depart) + ' wins by ' + duration(diff) + '.'
          : lead
        : duration(arrive - depart) + ' to City Hall.',
      prompt: other && other.badge !== n ? 'Board the ' + other.badge + ' instead' : 'Switch trains',
    };
  });
  return {
    options,
    details: rows.map(
      (r) =>
        r.badge +
        '  ·  Union Square ' +
        clock(r.depart) +
        ' → ' +
        example.destination +
        ' ' +
        clock(r.arrive),
    ),
  };
}

// WMATA gives a relative estimate. “Boarding” and “Arriving” are states,
// not zero-minute estimates. Check the exact destination on later trains.
function catchTrain(row, walk, rows) {
  const { minutesAway, detail, label } = row;
  if (minutesAway > walk) return 'About ' + (minutesAway - walk) + ' min to spare if the estimate holds.';
  if (minutesAway === walk) return 'It’s due just as you get there. No buffer.';
  const next = rows.find((r) => r.label === label && r.minutesAway > walk);
  const timing = minutesAway ? 'It’s due in ' + detail : 'It’s ' + detail.toLowerCase();
  return (
    timing +
    (next
      ? '. Try the ' + next.line + ' in ' + next.detail + ' to ' + label + '.'
      : '. I wouldn’t count on catching it.')
  );
}

function metroStory(person, rows) {
  const details = rows.map(
    (r) => r.line + ' Line  ·  ' + r.label + '  ·  ' + r.detail + (r.cars ? '  ·  ' + r.cars + ' cars' : ''),
  );
  const differentSign = (train) => rows.find((r) => r.line === train.line && r.label !== train.label);
  let first = rows[0];
  if (person === 0) first = rows.find((r) => r.minutesAway > 4) || first;
  if (person === 2) first = rows.find((r) => r.minutesAway >= 2) || first;
  if (person === 3) {
    // Find an actual pair with different destination signs, when available.
    first =
      rows.find((r) => r.label === 'New Carrollton' && differentSign(r)) || rows.find(differentSign) || first;
  } else if (person === 1) {
    first =
      rows.find((r) => rows.some((t) => t.label === r.label && t.cars && r.cars && t.cars > r.cars)) || first;
  }
  const second =
    (person === 3 && differentSign(first)) ||
    rows.find((r) => r !== first && r.label === first.label) ||
    rows.find((r) => r !== first);
  const options = [first, second].filter(Boolean).map((row, i) => {
    const { badge: n, label, detail, line, cars } = row;
    const timing = row.minutesAway ? 'due in ' + detail : detail.toLowerCase();
    const train = line + ' to ' + label;
    const report = row.answer || 'The ' + train + ' is ' + timing + '.';
    const length = cars ? cars + ' cars.' : 'No car count reported.';
    const base = {
      row,
      n,
      service: 'METRO',
      end: 'Look for ' + label + ' on the sign.',
      prompt: i ? 'First train' : 'Check another train',
    };
    if (person === 3) {
      const other = differentSign(row);
      const sign = other ? 'Skip the one marked ' + other.label + '.' : 'Look for ' + label + ' on the sign.';
      return {
        ...base,
        opposite: other?.label,
        q: i
          ? 'What if we go to ' + label + ' after the museum instead?'
          : other
            ? 'We’re leaving the museum. Both trains say ' + line + '. Which one goes to ' + label + '?'
            : 'We’re leaving the museum for ' + label + '. What line and sign do we look for?',
        demo: {
          q: 'Which way to ' + label + '?',
          prompt: other ? 'And ' + other.label.split('/')[0] + '?' : null,
          tip: other
            ? 'Take the ' + line + ' marked ' + label + '. Skip ' + other.label + '.'
            : 'Look for ' + label + ' on the ' + line + ' Line.',
          ask: 'Can our friend catch it after a short walk?',
          reply:
            row.minutesAway > 3
              ? 'They should make it if they leave now.'
              : 'I’d meet them here and take the next one.',
        },
        text: report + ' ' + sign,
        tip: train + ', ' + timing + '. ' + (other ? sign : length),
        ask: 'Our friend is 3 min away. Can we ride together?',
        reply: catchTrain(row, 3, rows),
        end: 'Back to sightseeing!',
      };
    }
    if (person === 1) {
      const longer = rows.find((r) => r !== row && r.label === label && r.cars && cars && r.cars > cars);
      const comparison = longer
        ? 'The ' +
          longer.line +
          ' to ' +
          label +
          ' has ' +
          longer.cars +
          ' cars and is ' +
          (longer.minutesAway ? 'due in ' : '') +
          longer.detail.toLowerCase() +
          '.'
        : 'I can’t confirm a longer train to ' + label + ' on this board.';
      return {
        ...base,
        q: 'I have a stroller. How long is the ' + train + '? Is there a longer one?',
        demo: {
          q: 'I’ve got a stroller. Is a longer train coming?',
          tip: longer
            ? 'Yes. The ' + longer.line + ' has ' + longer.cars + ' cars instead of ' + cars + '.'
            : length + ' I don’t see a longer one to ' + label + '.',
          ask: 'Will there be room for us?',
          reply: 'Metro shows train length, but not how full the cars are.',
        },
        text: report + ' ' + length + ' ' + comparison,
        tip: length + ' ' + comparison,
        ask: 'Does that tell me if there’s room for the stroller?',
        reply: 'No. Metro reports train length here, but I can’t see how full each car is.',
      };
    }
    const walk = person === 0 ? 4 : 2;
    const result = catchTrain(row, walk, rows);
    return {
      ...base,
      q:
        person === 0
          ? 'I’m a 4 min walk from Smithsonian. Can I catch the ' + train + '?'
          : 'My friends are 2 minutes away. Can they get on the ' + train + ' with me?',
      tip: result,
      text: report + ' ' + result,
      ask:
        person === 0
          ? 'What if I need two more minutes at the fare machine?'
          : 'What if they need two more minutes?',
      reply: catchTrain(row, walk + 2, rows),
    };
  });
  return { options, details };
}

function muniStory(person, rows, started) {
  const details = rows.map(
    (r) =>
      'N ' +
      r.detail +
      '  ·  ' +
      r.observation +
      ' ' +
      r.label +
      '  ·  ' +
      localTime(r.updated, examples.bay.zone, true),
  );
  const first = (person === 1 && rows.find((r) => r.observation === 'stopped at')) || rows[0];
  // Kai is meeting one specific train. Changing the car would change the person he is waiting for.
  const second = person !== 1 && rows.find((r) => r.detail !== first.detail && r.label !== first.label);
  const options = [first, second].filter(Boolean).map((row, i) => {
    const { badge: n, label, detail, observation } = row;
    const time = localTime(row.updated, examples.bay.zone, true);
    const location = detail + ' ' + observation + ' ' + label;
    const report = 'At ' + time + ', Muni reported N Judah train ' + location + '.';
    const base = {
      row,
      n,
      service: 'N JUDAH',
      text: report,
      tip: 'Muni saw ' + location + ' at ' + time + '.',
      end: detail + ' · ' + label,
      prompt: i ? 'Back to ' + first.detail : second ? 'Check ' + second.detail : '',
    };
    if (person === 1) {
      const stopped = observation === 'stopped at';
      return {
        ...base,
        pickup: true,
        demo: {
          q:
            'She’s on ' +
            detail +
            '. Is it at ' +
            label.replace(' St & ', ' & ').replace(/ Ave$/, '') +
            ' yet?',
          tip: stopped
            ? 'Yes. Muni last saw it stopped there.'
            : 'It was still ' + observation + ' that stop.',
          prompt: 'What do I text her?',
          ask: 'What should I text her?',
          reply: '“I’ll meet you at ' + label + '. Text me when you’re off.”',
        },
        q: 'I’m picking up my sister at ' + label + '. Is her N, ' + detail + ', there yet?',
        tip: stopped
          ? 'Muni showed ' + detail + ' stopped there at ' + time + '.'
          : 'At ' + time + ', ' + detail + ' was still ' + observation + ' that stop.',
        ask: 'What should I text her so we don’t miss each other?',
        reply: '“I’ll meet you at ' + label + '. Text me when you get off ' + detail + '.”',
      };
    }
    if (person === 2) {
      const age = Math.max(0, started - row.updated);
      const note =
        'The pin was ' +
        (age < 1000 ? 'just updated' : duration(age) + ' old') +
        '. One location can’t show a delay.';
      return {
        ...base,
        demo: {
          q: 'My train hasn’t moved on the map. Is it stuck?',
          tip: 'The N was last seen ' + observation + ' ' + label + '. One update can’t show a delay.',
          ask: 'What can I tell my manager?',
          reply: '“My N was last seen ' + observation + ' ' + label + '. I’ll keep you posted.”',
        },
        q: 'I’m late for work. Is ' + detail + ' stuck, or is my map out of date?',
        text: report + ' ' + note,
        tip: note,
        ask: 'What can I tell my manager for sure?',
        reply: '“My N was ' + observation + ' ' + label + ' at ' + time + '. I’ll keep you posted.”',
      };
    }
    if (person === 3)
      return {
        ...base,
        q: 'First time in San Francisco. We’re on ' + detail + '. What stop should we send our friends?',
        ask: 'Can you turn that into a meetup text?',
        reply: '“We’re on the N. Let’s meet at ' + label + '. I’ll text when we’re off.”',
        end: 'A photo for the album!',
      };
    const other = i ? first : second;
    return {
      ...base,
      q: other
        ? 'Which N did Muni report near ' + label + ', ' + detail + ' or ' + other.detail + '?'
        : 'My friend’s on ' + detail + '. Where was it last seen?',
      text:
        report +
        (other ? ' Muni last saw ' + other.detail + ' ' + other.observation + ' ' + other.label + '.' : ''),
      ask: other ? 'Where’s the other N?' : 'Can you give me an exact arrival time?',
      reply: other
        ? other.detail + ' was ' + other.observation + ' ' + other.label + '.'
        : 'The location report doesn’t include an arrival time.',
    };
  });
  return { options, details };
}

export function makeStory(city, person, readings, race = false) {
  const recorded = !readings.length;
  const rows = recorded ? replay(city, person, race) : readings;
  const time = recorded ? rows[0].updated : Date.now();
  const story =
    city === 'nyc'
      ? subwayStory(person, rows, time, race)
      : city === 'dc'
        ? metroStory(person, rows)
        : muniStory(person, rows, time);
  const date = new Date(rows[0].updated).toLocaleDateString('en-US', {
    timeZone: feedFor(city, person).zone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return { ...story, rows, recorded, date };
}

// Use a matched pair from a single board. Keep the express on the upper
// track even when the local reaches City Hall first.
export function cityHallComparison(readings = []) {
  const express = readings.find((r) => r.badge === '4' && r.count === 1);
  const local = readings.find((r) => r.badge === '6' && r.count === downtown.via.length + 1);
  const story = makeStory('nyc', 2, express && local ? [express, local] : [], true);
  const [first, second] = story.options;
  const start = Math.min(first.row.depart, second.row.depart) - 34000;
  // Finish both trips in 14 seconds so riders can step off before the next city.
  const speed = (second.row.arrive - start) / 14;
  const question = '4 or 6 — which gets me to City Hall first?';
  const result =
    first.row.arrive === second.row.arrive
      ? 'Both are due at the same time.'
      : 'Take the ' + first.n + '. It gets there first.';
  story.options.sort((a, b) => a.row.count - b.row.count);
  for (const option of story.options) {
    option.onboard =
      option.row.count === 1 ? 'City Hall is the next stop.' : 'Five stops to City Hall on the local.';
  }
  story.comparison = {
    question,
    result,
    first,
    time: (elapsed) => start + elapsed * speed,
    elapsed: (time) => (time - start) / speed,
  };
  return story;
}

// Short exchanges for the surrounding crowd use the same reading as the rider.
export function passengerQuestions(city, person, row) {
  if (city === 'dc')
    return [
      ['What sign should my friend look for?', row.line + ' Line toward ' + row.label + '.'],
      ['Can I catch it after a 3 min walk?', catchTrain(row, 3, [row])],
      [
        'Do we know if it’s crowded?',
        row.cars
          ? 'It has ' + row.cars + ' cars. There’s no passenger count here.'
          : 'The board doesn’t show crowding.',
      ],
    ];
  if (city === 'bay')
    return [
      ['Which number should I text my friend?', 'N Judah ' + row.detail + '.'],
      ['Where was it last seen?', row.detail + ' was ' + row.observation + ' ' + row.label + '.'],
      [
        'Can I promise I’ll be there in 5?',
        'No ETA here. The last location was reported at ' +
          localTime(row.updated, examples.bay.zone, true) +
          '.',
      ],
    ];
  const { destination, zone } = feedFor(city, person);
  return [
    [
      'When should my ride meet me?',
      'The ' +
        row.badge +
        ' is due at ' +
        destination +
        ' at ' +
        localTime(row.arrive, zone) +
        '. Allow time to get outside.',
    ],
    [
      'When does it leave?',
      'The ' + row.badge + ' leaves Union Square at ' + localTime(row.depart, zone) + '.',
    ],
    [
      'Time for a 5 min call on the train?',
      'The ride to ' +
        destination +
        ' takes ' +
        duration(row.arrive - row.depart) +
        '. ' +
        (row.arrive - row.depart > 300000 ? 'Enough time if you have signal.' : 'I’d keep it short.'),
    ],
  ];
}
