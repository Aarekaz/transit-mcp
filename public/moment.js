// The question stays in the sky. Its reply travels with the rider below.
const ease = (v) => {
  const t = Math.min(1, Math.max(0, v));
  return t * t * (3 - 2 * t);
};
export function closeUp(time) {
  return ease(time / 3.2) * (1 - ease((time - 5.05) / 1.15));
}

export function platformMoment(root) {
  const request = root.querySelector('.request'),
    answer = root.querySelector('.answer'),
    choose = root.querySelector('.choose');
  const reply = answer.querySelector('strong'),
    source = answer.querySelector('small');
  let current;
  function paint(state, offset, swap, point, fit) {
    const { elapsed: time, story, alt, focus } = state;
    if (!focus || time < 0.48 || time > 5.57) {
      root.hidden = true;
      current = null;
      return;
    }
    const op = story.options[alt];
    root.hidden = false;
    if (current !== op) {
      current = op;
      const lines = op.demo || op;
      request.textContent = lines.q;
      reply.textContent = lines.tip;
      const agency = { nyc: 'MTA', dc: 'Metro', bay: 'Muni' }[state.city];
      source.textContent = agency + (story.recorded ? ' · Replay' : '');
      choose.firstElementChild.textContent = op.pickup
        ? lines.prompt
        : story.options.length > 1
          ? lines.prompt || op.prompt
          : 'Ask on board';
      answer.hidden = choose.hidden = true;
    }
    const reveal = ease((time - 2.6) / 0.22) * ease((swap - 0.5) / 0.16);
    root.style.opacity = 1 - ease((time - 5.05) / 0.52);
    root.style.transform = 'translateX(' + offset * 100 + '%)';
    if (root.inert !== !!offset) root.inert = !!offset;
    const hidden = !reveal;
    const measure = answer.hidden;
    if (measure !== hidden) answer.hidden = choose.hidden = hidden;
    if (!hidden) {
      answer.style.opacity = choose.style.opacity = reveal;
      if (point.length) fit(answer, point[0], point[1] - 3, measure);
    }
  }
  return { paint, request, answer, choose };
}

// Compare only the trains in the exchange. The full board keeps the original
// order and precision, even if the station has since received new predictions.
export function showReadings(table, story, selected, feed, brief) {
  const subway = !!feed.destination;
  const metro = feed.tool === 'get_station_predictions';
  const rows = brief ? story.options.map((option) => option.row) : story.rows;
  const compareArrivals = brief && subway && rows.length === 2 && rows[0].badge !== rows[1].badge;
  table.classList.toggle('arrivals', compareArrivals);
  const headers = subway
    ? [brief ? 'Union Sq' : 'Union Square', feed.destination]
    : metro
      ? ['Toward', 'Due']
      : ['Train', 'Last seen'];
  const headings = table.tHead.rows[0].cells;
  headings[1].textContent = headers[0];
  headings[2].textContent = headers[1];
  table.setAttribute(
    'aria-label',
    compareArrivals ? 'Arrivals at ' + feed.destination
      : subway ? 'Departures and arrivals' : metro ? 'Smithsonian arrivals' : 'N Judah locations',
  );
  // Don't make two arrivals in the same minute look like a tie.
  const sameMinute = subway && rows.length === 2 &&
    Math.floor(rows[0].arrive / 60000) === Math.floor(rows[1].arrive / 60000);
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone: feed.zone,
    hour: 'numeric',
    minute: '2-digit',
    second: brief && !sameMinute ? undefined : '2-digit',
  });
  const body = table.tBodies[0];
  body.replaceChildren();
  for (const row of rows) {
    const tr = body.insertRow();
    if (row === selected) tr.setAttribute('aria-current', 'true');
    const badge = document.createElement('b');
    badge.dataset.route = badge.textContent = row.badge;
    if (metro) badge.setAttribute('aria-label', row.line + ' Line');
    tr.insertCell().append(badge);
    const from = tr.insertCell();
    const to = tr.insertCell();
    if (subway) {
      from.textContent = clock.format(row.depart);
      to.textContent = clock.format(row.arrive);
    } else if (metro) {
      from.textContent = row.label;
      to.textContent = row.detail;
      if (row.cars && !brief) from.append(' · ' + row.cars + ' cars');
    } else {
      from.textContent = row.detail;
      to.textContent = row.observation + ' ' + row.label;
      if (!brief) to.append(' · ' + clock.format(row.updated));
    }
  }
}
