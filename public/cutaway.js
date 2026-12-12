import { createPoster } from './poster.js';
import { cities as scenes, feedFor, makeStory, passengerQuestions } from './stories.js';
import { localTime } from './live.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const INTRO = 3.2;
const CROSSING = 2.7;
const ARRIVAL = 2.5;
const firstRider = { nyc: 0, dc: 3, bay: 1 };
const DURATION = 16;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function mountCutaway({ regions, cities, dialog, showTrip }) {
  const $ = (selector) => document.querySelector(selector);
  const world = $('.world'),
    canvas = world.querySelector('canvas');
  // A second backdrop is only painted while two stations are in view.
  let poster = createPoster(canvas),
    adjacent = createPoster(canvas);
  let pan, gesture;
  const tour = $('.tour'),
    toggle = tour.querySelector('button'),
    resume = tour.querySelector('.resume'),
    progress = tour.querySelector('.elapsed');
  const panel = $('#trip-panel'),
    place = $('.place');
  const storySection = $('.story'),
    data = $('.data'),
    lookup = $('#readings');
  const questions = $('.questions'),
    buttons = [...questions.querySelectorAll('button')];
  const chat = $('.chat'),
    aside = $('.aside');
  const riders = [...document.querySelectorAll('.riders button')];
  const legs = [...document.querySelectorAll('.legs button')];
  const say = $('.say'),
    tag = $('.scene-tag'),
    location = $('.location'),
    stamp = $('.stamp');
  const scrub = $('.scrub'),
    branch = $('.branch'),
    aboard = $('.aboard'),
    back = $('.back');
  const shutter = $('.shutter'),
    souvenir = $('#souvenir');
  const clock = $('.strip time'),
    watch = $('.watch'),
    next = $('.next');
  const nextCity = (step = 1) =>
    cities[
      (cities.findIndex((btn) => btn.dataset.city === state.city) + step + cities.length) % cities.length
    ];
  const state = {
    city: 'nyc',
    person: -1,
    elapsed: 0,
    cityTime: 0,
    alt: 0,
    story: null,
    reading: null,
  };
  let width,
    height,
    frame = 0,
    last,
    clockTimer,
    visible = false;
  let touring = !reduced.matches,
    lap = 0,
    paused = reduced.matches,
    asking = false,
    dwell = 0;
  const overview = () => state.person < 0;
  const lead = () => (firstRider[state.city] + lap) % riders.length;
  const scene = () => scenes[state.city];
  const boardRider = () => (overview() ? (touring ? lead() : 0) : state.person);
  const feed = () => feedFor(state.city, boardRider());
  const choice = () => state.story?.options[state.alt];
  const measured = new Map();
  // The faces in the strip stay available even when the camera leaves the platform.
  function targetAt(event) {
    if (event.target !== world || !panel.hidden) return;
    const x = event.offsetX - (pan?.offset || 0) * width;
    if (x < 0 || x > width) return;
    const person = poster.riderAt(event.offsetX, event.offsetY);
    if (person) return person;
    if (!overview()) return;
    const y = (event.offsetY / height) * 640;
    if (y >= 340 && y <= 436) return { rider: 1 };
    if (y >= 490 && y <= 583) return { rider: 2 };
  }
  function hoverRider(target) {
    riders.forEach((rider, i) => {
      rider.classList.toggle('highlight', i === target?.rider);
      buttons[i].classList.toggle('highlight', i === target?.rider);
    });
    world.classList.toggle('train-target', !!target);
  }

  function askPassenger(target, question = Math.abs(target.rider) % 3) {
    const person = boardRider();
    const row = choice()?.row || state.reading;
    const snapshot = row || makeStory(state.city, person, []).rows[0];
    const main = !overview() && target.rider === state.person && choice();
    const another = chat.querySelector('.another');
    // Follow-ups use the rider’s original board even if the live feed refreshes.
    const conversation = (op) => [
      [op.q, op.text, op.row],
      [op.ask, op.reply, op.row],
    ];
    const lines = main ? conversation(main) : passengerQuestions(state.city, person, snapshot);
    const alternative = state.story?.options[1 - state.alt];
    if (main && alternative) lines.push(...conversation(alternative));
    const aboard = state.elapsed >= 7.8 && state.elapsed < 11.75;
    let i = main ? Number(aboard) : question;
    const render = () => {
      const [q, answer, reading = snapshot] = lines[i];
      label(chat.querySelector('strong'), q);
      label(chat.querySelector('p'), answer);
      label(another, (main ? lines[(i + 1) % lines.length][0] : 'Ask another question') + '\u00a0→');
      label(
        chat.querySelector('small'),
        (state.story?.recorded || !row ? 'Replay · Dec 12 · ' : '') +
          feed().source +
          ' · ' +
          localTime(reading.updated, feed().zone, true),
      );
      measured.delete(chat);
      fit(chat, target.x, target.y - 27 * target.scale);
    };
    chat.hidden = false;
    another.onclick = () => {
      i = (i + 1) % lines.length;
      render();
    };
    render();
    schedule();
    chat.querySelector('.dismiss').focus({ preventScroll: true });
  }
  function dismissChat() {
    chat.hidden = true;
    schedule();
    if (overview() || say.hidden) toggle.focus({ preventScroll: true });
    else say.focus({ preventScroll: true });
  }
  function label(el, text) {
    if (el.textContent === text) return;
    el.textContent = text;
    measured.delete(el);
  }
  function fit(el, x, y) {
    if (!measured.has(el)) measured.set(el, [el.offsetWidth, el.offsetHeight]);
    const [w, h] = measured.get(el);
    const left = clamp(x - w / 2, 8, width - w - 8);
    const upper = clamp(y - h - 11, el === say ? 53 : 7, height - h - 12);
    el.style.transform = 'translate(' + left + 'px,' + upper + 'px)';
    el.style.setProperty('--tip', clamp(x - left, 16, w - 16) + 'px');
  }
  // A second voice beside the main rider, only where the two bubbles fit.
  let neighbor, sideQuestion;
  function crowdBubble(tm, x, y) {
    const moment = tm > 0.6 && tm < 4.7 ? 0 : tm > 8 && tm < 11.55 ? 1 : tm > 13.7 && tm < 15.8 ? 2 : -1;
    if (moment < 0 || !choice()) {
      neighbor = null;
      aside.hidden = true;
      return;
    }
    const compact = width < 750;
    const gap = compact ? 46 : 128;
    const head = (p) => p.y - 27 * p.scale;
    const fits = (p) =>
      p.rider < 0 &&
      p.x > gap &&
      p.x < width - gap &&
      head(p) > (p.x < 290 ? 138 : 90) &&
      p.y < height &&
      (Math.abs(x - p.x) > (compact ? 186 : 348) || Math.abs(y - head(p)) > 124);
    const candidate =
      poster.people.find((p) => p.rider === neighbor?.rider && fits(p)) || poster.people.findLast(fits);
    if (!candidate) {
      aside.hidden = true;
      return;
    }
    if (aside.hidden || candidate.rider !== neighbor?.rider || sideQuestion !== moment) {
      sideQuestion = moment;
      const q = passengerQuestions(state.city, state.person, choice().row)[moment][0];
      aside.hidden = false;
      label(aside, compact ? '•••' : q);
      aside.setAttribute('aria-label', q);
    }
    neighbor = candidate;
    fit(aside, neighbor.x, head(neighbor));
  }
  function cameraState() {
    // Let the train finish pulling away during the stop at the destination.
    return state.elapsed === DURATION && dwell > 0 ? { ...state, elapsed: DURATION + dwell } : state;
  }
  function draw() {
    if (!width || !height) return;
    const position = poster.paint(cameraState(), pan?.offset);
    if (pan) {
      adjacent.paint(pan.scene, pan.offset + pan.side);
      poster.divider(pan.offset + (pan.side > 0 ? 1 : 0));
      world.style.setProperty('--track-x', pan.offset * width + 'px');
      world.style.setProperty('--track-opacity', Math.max(0, 1 - Math.abs(pan.offset) * 5));
    }
    if (overview()) {
      if (!measured.has(buttons[0])) position.forEach(([x, y], i) => fit(buttons[i], x, y));
      progress.style.strokeDashoffset = '1';
      return;
    }
    const [x, y, opacity] = position;
    const tm = state.elapsed,
      op = choice();
    const photo = state.person === 3 && tm >= 15.8;
    shutter.hidden = !photo;
    say.hidden = photo;
    const [name, place, question] = scene().riders[state.person];
    const destination = state.person === 3 ? 'Grand Central' : place;
    const subway = state.city === 'nyc';
    const stage = tm < 5.45 ? 0 : tm < 7.8 ? 1 : tm < 11.75 ? 2 : 3;
    const answering = (tm >= 2.7 && stage === 0) || (tm >= 9.4 && stage === 2);
    let phase, line;
    if (tm < 2.7) {
      phase = scene().station;
      line = op?.q || question;
      if (!op) phase = 'Checking ' + feed().source + '…';
    } else if (stage === 0) {
      phase = 'Transit MCP';
      line = op.tip;
    } else if (stage === 1) {
      phase = tm < 6.75 ? 'Boarding the ' + op.n : tm < 7.38 ? 'Doors closing' : 'Leaving the station';
      line =
        tm < 6.75
          ? 'That’s ' + (state.person === 3 ? 'our' : 'my') + ' train.'
          : tm < 7.38
            ? 'Doors closing…'
            : 'Off we go!';
    } else if (stage === 2) {
      phase = answering ? 'Reply on the ' + op.n : 'On the ' + op.n;
      line = answering ? op.reply : op.ask;
    } else {
      phase = subway ? destination + ' · ' + op.in : 'End of ride';
      line = op.end;
    }
    label(tag, name + ' / ' + phase);
    label(location, subway && stage === 3 ? destination : stage === 2 ? 'On the ' + op.n : scene().station);
    label(say, line);
    say.classList.toggle('answer', answering);
    say.style.setProperty('--speech-opacity', opacity);
    fit(photo ? shutter : say, x, y);
    crowdBubble(tm, x, y);
    if (+scrub.value !== Math.round(tm * 10)) scrub.value = Math.round(tm * 10);
    if (scrub.getAttribute('aria-valuetext') !== phase) {
      scrub.setAttribute('aria-valuetext', phase);
      legs.forEach((leg, i) => {
        if (stage === i) leg.setAttribute('aria-current', 'step');
        else leg.removeAttribute('aria-current');
      });
    }
    progress.style.strokeDashoffset = String(1 - tm / DURATION);
  }
  function resize() {
    width = world.clientWidth;
    height = world.clientHeight;
    if (!width || !height) return;
    poster.resize();
    if (pan) adjacent.resize();
    measured.clear();
    aside.hidden = true;
    if (!chat.hidden) {
      chat.hidden = true;
      schedule();
    }
    draw();
  }
  function updateClock() {
    clearTimeout(clockTimer);
    if (!visible || document.hidden || !overview()) return;
    clock.dateTime = new Date().toISOString();
    clock.textContent = localTime(Date.now(), feed().zone, true);
    clockTimer = setTimeout(updateClock, 60000 - (Date.now() % 60000));
  }
  function tick(now) {
    if (now - last < 1000 / 65) {
      frame = requestAnimationFrame(tick);
      return;
    }
    const delta = (now - last) / 1000;
    last = now;
    state.cityTime += delta;
    if (pan) {
      pan.scene.cityTime += delta;
      if (pan.scene.elapsed >= DURATION) pan.scene.elapsed += delta;
      if (pan.duration) {
        const t = Math.min(1, (pan.time += delta) / pan.duration);
        pan.offset = pan.start * (1 - t * t * (3 - 2 * t));
        if (t === 1) finishPan();
      }
    }
    if (gesture?.dragging) {
      // Keep the commuters moving but hold the ride until the gesture resolves.
      draw();
      frame = requestAnimationFrame(tick);
      return;
    }
    if (overview()) {
      dwell += delta;
      if (touring && dwell >= INTRO) return select(state.city, lead());
    } else if (state.elapsed >= DURATION) {
      if (!touring) {
        paused = true;
        return schedule();
      }
      dwell += delta;
      if (dwell >= ARRIVAL) return advanceCity();
      if (dwell > ARRIVAL - 0.42 && !reduced.matches) {
        world.style.setProperty('--departure', (ARRIVAL - dwell) / 0.42);
      }
    } else {
      // Give longer questions and answers time to read without slowing
      // traffic or the rest of the platform. Start the ride with its reading.
      const tm = state.elapsed;
      const op = choice();
      if (op) {
        let speed = 1;
        if ((tm > 5.25 && tm < 7.8) || (tm > 11.75 && tm < 13.1) || (state.person === 3 && tm > 13.1))
          speed = 0.53;
        else if (tm > 1.2 && tm < 2.7 && op.q.length > 45) speed = 0.5;
        else if (tm >= 2.7 && tm < 5.25 && op.tip.length > 40) speed = 0.7;
        else if (tm > 8 && tm < 9.4) speed = 0.52;
        else if (tm >= 9.4 && tm < 11.75 && op.reply.length > 35) speed = 0.75;
        state.elapsed = Math.min(DURATION, tm + delta * speed);
      }
    }
    draw();
    frame = requestAnimationFrame(tick);
  }
  function advanceCity() {
    const city = nextCity().dataset.city;
    if (city === 'nyc') lap++;
    select(city);
  }
  function schedule() {
    cancelAnimationFrame(frame);
    last = performance.now();
    const stopped = paused || !chat.hidden || !panel.hidden;
    const cityMode = touring || (overview() && reduced.matches);
    storySection.hidden = touring || overview();
    tour.classList.toggle('paused', stopped);
    toggle.title =
      (stopped ? 'Play ' : 'Pause ') + (cityMode ? 'city tour' : overview() ? 'station' : 'journey');
    toggle.setAttribute('aria-label', toggle.title);
    toggle.querySelector('span').hidden = !cityMode;
    resume.hidden = cityMode;
    const active = visible && !stopped && !document.hidden && !dialog.open && !souvenir.open;
    if (active) frame = requestAnimationFrame(tick);
    for (const el of [$('.conversation'), $('.response')])
      el.setAttribute('aria-live', touring ? 'off' : 'polite');
  }
  function showPanel(open, details = false) {
    place.setAttribute('aria-expanded', String(open && !details));
    panel.hidden = !open;
    disclose(open && details);
    if (open) {
      chat.hidden = true;
      panel.scrollTop = 0;
      $('.panel-close').focus({ preventScroll: true });
    }
    schedule();
  }
  function disclose(open) {
    data.setAttribute('aria-expanded', String(open));
    lookup.hidden = !open;
    label(data.querySelector('span'), open ? '−' : '+');
  }
  function dialogue() {
    const op = choice();
    const [, , question] = scene().riders[state.person];
    const loading = !op;
    label($('.conversation h2'), asking ? op.ask : op?.q || question);
    label(
      $('.conversation p'),
      asking ? op.reply : op?.text || 'Checking ' + feed().source + ' through Transit MCP…',
    );
    label(aboard, asking ? 'Continue ride →' : 'Ask on board ↗');
    label(legs[0], state.person === 0 || state.person === 3 ? 'Street' : 'Platform');
    label(legs[3], state.person === 3 ? 'Sightseeing' : 'Arrive');
    $('.drive').hidden = $('.legs').hidden = scrub.hidden = data.hidden = loading;
    if (loading) {
      label(stamp, 'Checking ' + feed().source + '…');
      return;
    }
    branch.hidden = state.story.options.length < 2;
    label(branch, op.prompt);
    label(lookup.querySelector('code'), 'Transit MCP · ' + feed().tool);
    const source = feed().source + ' · ' + localTime(op.row.updated, feed().zone, true);
    label(stamp, (state.story.recorded ? 'Replay · Dec 12, 2026 · ' : 'Snapshot · ') + source);
    const description = document.createElement('p');
    description.textContent =
      'Scripted conversation and illustrated motion. ' +
      (state.story.featured
        ? 'Recorded MTA predictions from Union Square.'
        : state.story.recorded
          ? 'Archived readings shown because live data was unavailable.'
          : 'Readings are held for this ride. Tap the station name for live updates.');
    lookup.querySelector('.sources').replaceChildren(
      description,
      ...state.story.details.map((detail, i) => {
        const p = document.createElement('p');
        if (state.story.rows[i] === op.row) p.setAttribute('aria-current', 'true');
        p.textContent = (state.story.rows[i] === op.row ? '✓ ' : '') + detail;
        return p;
      }),
    );
  }
  function update(rows, loading) {
    state.reading = rows[0];
    if (!overview() && !state.story && !loading) {
      state.story = makeStory(state.city, state.person, rows);
      dialogue();
    }
    draw();
  }
  function finishPan() {
    pan = null;
    world.classList.remove('panning');
    world.style.removeProperty('--track-x');
    world.style.removeProperty('--track-opacity');
    world.style.removeProperty('--departure');
  }

  function select(city, person = -1, manual = false, story = null) {
    hoverRider(null);
    const crossing = state.city !== city && !reduced.matches && visible;
    const side = city === nextCity().dataset.city ? 1 : -1;
    // On a swipe the destination is already partly visible under the finger.
    const offset = pan?.scene.city === city ? pan.side + pan.offset : side;
    const duration = manual || gesture?.dragging ? 0.8 * Math.sqrt(Math.abs(offset)) : CROSSING;
    gesture = null;
    finishPan();
    if (crossing && offset) {
      pan = { scene: { ...cameraState() }, side: -side, offset, start: offset, time: 0, duration };
      [poster, adjacent] = [adjacent, poster];
      world.classList.add('panning');
    }
    Object.assign(state, { city, person, story, alt: 0, elapsed: 0, reading: null });
    dwell = pan ? -duration : 0;
    asking = false;
    touring = !manual;
    const home = overview();
    paused = manual && reduced.matches;
    disclose(false);
    questions.hidden = clock.hidden = !home;
    watch.hidden = city !== 'nyc';
    next.hidden = person !== 3;
    label(next, nextCity().querySelector('strong').textContent + ' →');
    shutter.hidden = aside.hidden = true;
    stamp.hidden = tag.hidden = say.hidden = home;
    canvas.setAttribute(
      'aria-label',
      cities.find((btn) => btn.dataset.city === city).querySelector('strong').textContent +
        ' · Illustrated street and rail platforms at ' +
        scene().station,
    );
    cities.forEach((btn) => btn.setAttribute('aria-pressed', String(city === btn.dataset.city)));
    scene().riders.forEach(([name, place, q], i) => {
      label(riders[i].querySelector('span'), name);
      riders[i].title = q;
      riders[i].setAttribute('aria-pressed', String(person === i));
      label(buttons[i].querySelector('span'), name + ' · ' + place);
      label(buttons[i].querySelector('strong'), q);
    });
    if (home) {
      progress.style.strokeDashoffset = '1';
      label(location, scene().station);
    } else dialogue();
    resize();
    showTrip(city, boardRider());
    updateClock();
    showPanel(false);
  }
  function seek(seconds, play = false) {
    if (!state.story) return;
    finishPan();
    touring = false;
    dwell = 0;
    chat.hidden = true;
    const wasAsking = asking;
    asking = false;
    state.cityTime += seconds - state.elapsed;
    state.elapsed = seconds;
    paused = !play;
    if (wasAsking || seconds === 0) dialogue();
    draw();
    schedule();
  }
  function takePhoto() {
    seek(DURATION);
    const photo = souvenir.querySelector('canvas');
    const caption = { nyc: 'Grand Central, New York', dc: 'Washington, DC', bay: 'San Francisco' }[
      state.city
    ];
    label(souvenir.querySelector('strong'), caption);
    photo.setAttribute('aria-label', 'Ana and Kit in ' + caption);
    // Crop a keepsake out of the street layer, excluding all interface controls.
    const w = canvas.width,
      h = Math.round((canvas.height * 285) / 640);
    const crop = Math.min(w, h * 2.55);
    photo.width = crop;
    photo.height = h;
    photo
      .getContext('2d')
      .drawImage(canvas, Math.min(w - crop, w * 0.59 - crop / 2), 0, crop, h, 0, 0, crop, h);
    souvenir.showModal();
  }
  function enableSwipes() {
    let suppressClick = false;
    world.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick = false;
      if (!panel.hidden || !chat.hidden) return;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
    });
    world.addEventListener('pointermove', (event) => {
      if (gesture?.id !== event.pointerId) return;
      const dx = event.clientX - gesture.x;
      if (!gesture.dragging) {
        const dy = event.clientY - gesture.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
        if (Math.abs(dx) < Math.abs(dy) * 1.3) {
          gesture = null;
          return;
        }
        gesture.dragging = suppressClick = true;
        // Take the camera from its current position even midway through a pan.
        gesture.origin = pan?.offset || 0;
        if (pan) pan.duration = 0;
        world.setPointerCapture(event.pointerId);
        hoverRider(null);
      }
      if (reduced.matches) return;
      const offset = clamp(gesture.origin + dx / width, -1, 1);
      const side = offset < 0 ? 1 : -1;
      if (pan?.side !== side) {
        // Preview only. A cancelled drag must not switch the board's live feed.
        const city = nextCity(side).dataset.city;
        const scene = { city, person: -1, elapsed: 0, cityTime: state.cityTime };
        adjacent.resize();
        pan = { scene, side };
        world.classList.add('panning');
      }
      pan.offset = offset;
      if (paused) draw();
    });
    function release(event) {
      if (gesture?.id !== event.pointerId) return;
      if (gesture.dragging) {
        const dx = event.clientX - gesture.x;
        const distance = Math.abs(dx);
        const flick = distance > 36 && distance > (event.timeStamp - gesture.time) * 0.55;
        const offset = gesture.origin + dx / width;
        const threshold = gesture.origin ? 0.5 : 0.18;
        if (event.type === 'pointerup' && (Math.abs(offset) >= threshold || (flick && offset * dx > 0))) {
          const city = nextCity(offset < 0 ? 1 : -1).dataset.city;
          const hold = paused;
          select(city, -1, !touring);
          if (hold) {
            paused = true;
            finishPan();
            draw();
            schedule();
          }
          return;
        }
        if (pan) {
          if (paused || !pan.offset) {
            finishPan();
            draw();
          } else Object.assign(pan, { time: 0, start: pan.offset, duration: 0.32 });
        }
      }
      gesture = null;
    }
    world.addEventListener('pointerup', release);
    world.addEventListener('pointercancel', release);
    // Touch implicitly captures the initial button. Its loss of capture when
    // we take over a horizontal swipe is not the end of the gesture.
    world.addEventListener('lostpointercapture', (event) => {
      if (event.target === world) release(event);
    });
    world.addEventListener(
      'click',
      (event) => {
        if (suppressClick && event.detail) {
          event.stopImmediatePropagation();
          suppressClick = false;
        }
      },
      true,
    );
  }

  function start() {
    enableSwipes();
    place.onclick = () => showPanel(panel.hidden || !lookup.hidden);
    const closePanel = () => {
      const trigger = lookup.hidden ? place : data;
      showPanel(false);
      trigger.focus({ preventScroll: true });
    };
    $('.panel-close').onclick = closePanel;
    shutter.onclick = takePhoto;
    souvenir.querySelector('button').onclick = () => souvenir.close();
    souvenir.onclick = (e) => {
      if (e.target === souvenir) souvenir.close();
    };
    world.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'mouse' && !gesture?.dragging) hoverRider(targetAt(event));
    });
    world.addEventListener('pointerleave', () => hoverRider(null));
    chat.querySelector('.dismiss').onclick = dismissChat;
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || dialog.open || souvenir.open) return;
      if (!panel.hidden) closePanel();
      else if (!chat.hidden) dismissChat();
    });
    document.addEventListener(
      'click',
      (event) => {
        if (!panel.hidden && !event.target.closest('#trip-panel, .place, .data, .tour')) {
          showPanel(false);
          if (event.target === world) event.stopPropagation();
        }
        if (!chat.hidden && !world.contains(event.target) && !tour.contains(event.target)) {
          chat.hidden = true;
          schedule();
        }
      },
      true,
    );
    aside.onclick = () => askPassenger(neighbor, sideQuestion);
    say.onclick = () => {
      const rect = say.getBoundingClientRect();
      const bounds = world.getBoundingClientRect();
      askPassenger({
        rider: state.person,
        x: rect.left - bounds.left + parseFloat(say.style.getPropertyValue('--tip')),
        y: rect.bottom - bounds.top,
        scale: 0,
      });
    };
    world.addEventListener('click', (event) => {
      if (event.target !== world) return;
      if (!chat.hidden) return dismissChat();
      const target = targetAt(event);
      if (!target) return;
      if (target.rider >= 0 && target.rider !== state.person) riders[target.rider].click();
      else askPassenger(target);
    });
    watch.onclick = () => {
      select('nyc', 2, true, makeStory('nyc', 2, [], true));
      back.focus({ preventScroll: true });
    };
    next.onclick = () => {
      select(nextCity().dataset.city, 3, true);
      back.focus({ preventScroll: true });
    };
    $('#scene').hidden = tour.hidden = regions.hidden = false;
    riders.forEach((rider, i) => {
      poster.portrait(rider.querySelector('canvas'), i);
      rider.onclick = () => select(state.city, i, true);
      buttons[i].onclick = () => {
        rider.click();
        rider.focus({ preventScroll: true });
      };
    });
    select('nyc', -1, reduced.matches);
    cities.forEach((btn) => (btn.onclick = () => select(btn.dataset.city, -1, true)));
    back.onclick = () => {
      const i = state.person;
      select(state.city, -1, true);
      buttons[i].focus({ preventScroll: true });
    };
    data.onclick = () => showPanel(lookup.hidden, true);
    branch.onclick = () => {
      state.alt = 1 - state.alt;
      seek(0, !reduced.matches);
    };
    $('.restart').onclick = () => seek(0, true);
    aboard.onclick = () => {
      if (asking) return seek(state.elapsed, true);
      touring = false;
      asking = true;
      paused = true;
      state.elapsed = 9.6;
      disclose(false);
      dialogue();
      draw();
      schedule();
    };
    scrub.oninput = () => seek(+scrub.value / 10);
    legs.forEach(
      (leg, i) =>
        (leg.onclick = () => {
          if (i === 1 && !reduced.matches) seek(5.15, true);
          else seek([0, 6.2, 9.6, 16][i]);
        }),
    );
    function resumeTour() {
      chat.hidden = true;
      showPanel(false);
      if (state.elapsed >= DURATION) {
        advanceCity();
      } else {
        touring = true;
        paused = asking = false;
        dwell = 0;
        disclose(false);
        if (overview()) showTrip(state.city, lead());
        else dialogue();
        schedule();
      }
      toggle.focus({ preventScroll: true });
    }
    resume.onclick = resumeTour;
    toggle.onclick = () => {
      if (!chat.hidden) return dismissChat();
      if (!panel.hidden) return showPanel(false);
      if (overview() && !touring && reduced.matches) return resumeTour();
      if (!touring && state.elapsed === DURATION) return seek(0, true);
      if (asking) return seek(state.elapsed, true);
      paused = !paused;
      schedule();
    };
    // Keep transient controls on screen while someone is using the keyboard.
    for (const el of [questions, shutter, aside, $('.riders'), regions]) {
      el.addEventListener('focusin', (event) => {
        if (!event.target.matches(':focus-visible')) return;
        if (pan && world.contains(event.target)) {
          finishPan();
          draw();
        }
        if (touring && panel.hidden) {
          paused = true;
          schedule();
        }
      });
    }
    scrub.onpointerdown = () => {
      touring = false;
      paused = true;
      schedule();
    };
    document.addEventListener('visibilitychange', () => {
      updateClock();
      schedule();
    });
    reduced.addEventListener('change', () => {
      if (reduced.matches) {
        paused = true;
        gesture = null;
        finishPan();
        draw();
      }
      schedule();
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', resize);
    new MutationObserver(resize).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    new MutationObserver(schedule).observe(dialog, { attributes: true, attributeFilter: ['open'] });
    new ResizeObserver(resize).observe(world);
  }
  return {
    start,
    update,
    ride(reading) {
      const person = boardRider();
      select(state.city, person, true, makeStory(state.city, person, [reading]));
      window.scrollTo({ top: 0, behavior: reduced.matches ? 'instant' : 'smooth' });
      back.focus({ preventScroll: true });
    },
    visibility(inView) {
      visible = inView;
      updateClock();
      schedule();
    },
  };
}
