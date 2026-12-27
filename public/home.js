import { mountCutaway } from './cutaway.js';
import { feedFor } from './stories.js';
import { examples, fetchReadings, localTime } from './live.js';

const cities = Array.from(document.querySelectorAll('.regions button'));
const trip = document.querySelector('#trip');
const title = trip.querySelector('#board-title');
const source = trip.querySelector('#source');
const updated = trip.querySelector('#updated');
const response = trip.querySelector('.response');
const retry = trip.querySelector('.refresh');
const board = trip.querySelector('.board');
let example;
let readings = [];
let request;
let timer;
let refreshAt = 0;
let visible = false;

function showBoard() {
  cutaway.update(readings, false);
  const first = readings[0];
  const subway = example.tool === 'get_departures';
  const metro = example === examples.dc;
  const stamp = subway ? 'Live' : metro ? 'Checked' : 'Seen';
  updated.textContent = stamp + ' ' + localTime(first.updated, example.zone, true);
  const items = readings.map((reading) => {
    const item = document.createElement('li');
    const select = document.createElement('button');
    select.type = 'button';
    const badge = document.createElement('b');
    badge.dataset.route = reading.badge;
    badge.textContent = reading.badge;
    const label = document.createElement('span');
    const detail = document.createElement('strong');
    if (subway) {
      label.textContent = reading.service;
      detail.textContent =
        localTime(reading.depart, example.zone) + ' → ' + localTime(reading.arrive, example.zone);
    } else if (metro) {
      label.textContent = reading.label + (reading.cars ? ' · ' + reading.cars + ' cars' : '');
      detail.textContent = reading.detail;
    } else {
      label.textContent = reading.observation + ' ' + reading.label;
      detail.textContent = reading.detail;
    }
    const arrow = document.createElement('span');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '↗';
    select.append(badge, label, detail, arrow);
    select.title = 'Ride this train';
    select.setAttribute('aria-label', 'Ride · ' + reading.answer);
    select.onclick = () => {
      if (reading.expires <= Date.now()) {
        if (!request) refresh();
        return;
      }
      cutaway.ride(reading);
    };
    item.append(select);
    return item;
  });
  const focused = [...board.children].findIndex((row) => row.contains(document.activeElement));
  board.replaceChildren(...items);
  response.hidden = retry.hidden = true;
  board.hidden = false;
  if (focused >= 0)
    board.children[Math.min(focused, items.length - 1)].firstChild.focus({ preventScroll: true });
}

function showMessage(message) {
  const loading = !message;
  cutaway.update([], loading);
  readings = [];
  refreshAt = 0;
  board.hidden = true;
  updated.textContent = loading ? 'Checking…' : 'No live data';
  response.hidden = false;
  response.textContent = message || 'Checking ' + example.source + ' through Transit MCP…';
  retry.hidden = loading;
}

async function refresh() {
  clearTimeout(timer);
  const current = new AbortController();
  request = current;
  const timeout = setTimeout(() => current.abort(), 12_000);
  // Keep the previous board in place while fetching, only until its first reading expires.
  const remaining = Math.min(...readings.map((ride) => ride.expires)) - Date.now();
  if (!readings.length || remaining <= 0) showMessage();
  else timer = setTimeout(showMessage, remaining);
  try {
    const next = await fetchReadings(example, current.signal);
    if (request !== current) return;
    clearTimeout(timer);
    if (!next.length) return showMessage(example.empty);
    readings = next;
    showBoard();
    const expiry = Math.min(...readings.map((ride) => ride.expires));
    refreshAt = Math.min(Date.now() + 30_000, expiry);
    timer = setTimeout(refresh, refreshAt - Date.now());
  } catch {
    if (request === current) {
      clearTimeout(timer);
      showMessage(`Couldn’t reach ${example.source} through Transit MCP. Try again in a moment.`);
    }
  } finally {
    clearTimeout(timeout);
    if (request === current) request = undefined;
  }
}

function syncFeed() {
  clearTimeout(timer);
  request?.abort();
  request = undefined;
  if (!visible || document.hidden) return;
  if (refreshAt > Date.now()) timer = setTimeout(refresh, refreshAt - Date.now());
  else refresh();
}

function showTrip(city, person) {
  trip.dataset.city = city;
  const next = feedFor(city, person);
  if (example === next && readings[0]?.expires > Date.now()) {
    cutaway.update(readings, false);
    return;
  }
  if (example === next && request) return;
  example = next;
  source.textContent = example.source;
  source.href = example.url;
  title.textContent =
    city === 'nyc'
      ? 'Union Square → ' + example.destination
      : city === 'dc'
        ? 'Smithsonian arrivals'
        : 'N Judah trains';
  showMessage();
  trip.hidden = false;
  syncFeed();
}

retry.onclick = () => {
  if (!request) refresh();
};

const dialog = document.querySelector('#install-dialog');
const endpoint = document.querySelector('#endpoint');
document.querySelectorAll('[data-open-install]').forEach((link) => {
  link.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const { context, question, follow, leadIn } = cutaway.prompt();
    document.querySelector('#connect-question').textContent = '“' + (follow || question) + '”';
    prompt.textContent =
      setup +
      ' Then use the latest transit data for ' +
      context +
      ' to answer this question. ' +
      (leadIn ? leadIn + ' ' : '') +
      question +
      (follow && follow !== question ? ' ' + follow : '') +
      ' If live data is missing, say so.';
    dialog.querySelector('[data-copy-prompt]').title = prompt.textContent;
    dialog.showModal();
  });
});
dialog.querySelector('.dialog-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (event) => {
  if (event.target === dialog) dialog.close();
});

const tabs = Array.from(dialog.querySelectorAll('[role=tab]'));
function selectTab(next) {
  for (const tab of tabs) {
    const active = tab === next;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
  }
  next.focus();
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    const keys = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    selectTab(tabs[keys[event.key]]);
  });
});

endpoint.addEventListener('click', () => endpoint.select());
const prompt = document.querySelector('#agent-prompt');
const setup = prompt.textContent.trim();
document.querySelectorAll('[data-copy-url], [data-copy-prompt], .copy-snippet').forEach((button) => {
  const label = button.querySelector('span') || button;
  const original = label.textContent;
  const source = button.hasAttribute('data-copy-url')
    ? endpoint
    : button.hasAttribute('data-copy-prompt')
      ? prompt
      : button.parentElement.querySelector('pre code');
  if (source === prompt) button.title = prompt.textContent;
  let reset;
  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(source === endpoint ? endpoint.value : source.textContent.trim());
      label.textContent = source === prompt ? 'Copied · Paste into agent' : 'Copied';
    } catch {
      if (source === prompt) source.hidden = false;
      else if (!dialog.open) dialog.showModal();
      if (source === endpoint) {
        endpoint.focus();
        endpoint.select();
      } else {
        const range = document.createRange();
        range.selectNodeContents(source);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      }
      label.textContent = 'Copy manually';
    }
    clearTimeout(reset);
    reset = setTimeout(() => {
      label.textContent = original;
    }, 2000);
  });
});

const cutaway = mountCutaway({ cities, dialog, showTrip });
cutaway.start();
let onScreen = false,
  readingBoard = false;
const visibility = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.target === trip) readingBoard = entry.isIntersecting;
      else onScreen = entry.isIntersecting;
    }
    if (visible !== (onScreen || readingBoard)) {
      visible = onScreen || readingBoard;
      syncFeed();
    }
    cutaway.visibility(onScreen);
  },
  { threshold: [0, 0.15, 0.85, 1] },
);
visibility.observe(document.querySelector('.world'));
visibility.observe(trip);
document.addEventListener('visibilitychange', syncFeed);
