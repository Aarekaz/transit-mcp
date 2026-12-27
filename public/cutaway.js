import { createPoster } from './poster.js';
import { cities as scenes, cityHallComparison, feedFor, makeStory, passengerQuestions } from './stories.js';
import { localTime } from './live.js';
import { closeUp, platformMoment, showReadings } from './moment.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const INTRO = 3.2;
const CROSSING = 2.7;
const ARRIVAL = 2.5;
// Two circuits of New York, Washington and San Francisco.
const demos = { nyc: [2, 0], dc: [3, 1], bay: [1, 2] };
const DURATION = 16;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function mountCutaway({ cities, dialog, showTrip }) {
  const $ = (selector) => document.querySelector(selector);
  const world = $('.world'),
    canvas = world.querySelector('canvas');
  const moment = platformMoment($('.moment'));
  let swap = 1;
  // A second backdrop is only painted while two stations are in view.
  let poster = createPoster(canvas),
    adjacent = createPoster(canvas);
  let pan, gesture;
  const tour = $('.tour'),
    toggle = $('.playback'),
    resume = tour.querySelector('.resume');
  const replayBubble = $('.replay-bubble'),
    replayText = replayBubble.querySelector('strong'),
    both = $('.both-trains'),
    tracks = [...document.querySelectorAll('.track')],
    compareRide = $('.compare-ride');
  const panel = $('#trip-panel'),
    place = $('.place');
  const storySection = $('.story'),
    data = $('.data'),
    lookup = $('#readings');
  const questions = $('.questions'),
    buttons = [...questions.querySelectorAll('button')];
  const chat = $('.chat');
  const riders = [...document.querySelectorAll('.riders button')];
  const legs = [...document.querySelectorAll('.legs button')];
  const say = $('.say'),
    stamp = $('.stamp');
  const scrub = $('.scrub'),
    branch = $('.branch'),
    aboard = $('.aboard'),
    back = $('.back');
  const shutter = $('.shutter'),
    souvenir = $('#souvenir');
  const watch = $('.watch'),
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
    onboard: false,
    story: null,
    readings: [],
  };
  let width,
    height,
    frame = 0,
    last,
    visible = false;
  let touring = !reduced.matches,
    lap = 0,
    paused = reduced.matches,
    asking = false,
    dwell = 0;
  const overview = () => state.person < 0;
  const comparison = () => state.story?.comparison;
  const lead = () => demos[state.city][lap];
  const scene = () => scenes[state.city];
  const boardRider = () => (overview() ? (touring ? lead() : 0) : state.person);
  const feed = () => feedFor(state.city, boardRider());
  const choice = () => state.story?.options[state.alt];
  const speech = () => (touring && choice()?.demo) || choice();
  const currentReadings = () => state.readings.filter((row) => row.expires > Date.now());
  const measured = new Map();
  // Rider buttons follow their actors, then dock when the camera leaves the platform.
  function targetAt(event) {
    if (event.target !== world || !panel.hidden) return;
    const x = event.offsetX - (pan?.offset || 0) * width;
    if (x < 0 || x > width) return;
    const person = poster.riderAt(event.offsetX, event.offsetY);
    if (person) return person;
    if (!overview()) return;
    const y = event.offsetY / height;
    if (y >= 0.55 && y <= 0.87) return { rider: lead() };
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
    const row = choice()?.row || state.readings[0];
    const fallback = !row && makeStory(state.city, person, []);
    const snapshot = row || fallback.rows[0];
    const main = !overview() && target.rider === state.person && choice();
    const another = chat.querySelector('.another');
    // Follow-ups use the rider’s original board even if the live feed refreshes.
    const conversation = (op) => [
      [op.q, op.text],
      [op.ask, op.reply],
    ];
    const lines = main ? conversation(main) : passengerQuestions(state.city, person, snapshot);
    const alternative = state.story?.options[1 - state.alt];
    if (main && alternative) lines.push(...conversation(alternative));
    const aboard = comparison() ? state.onboard : state.elapsed >= 7.8 && state.elapsed < 11.75;
    let i = main ? Number(aboard) : question;
    const render = () => {
      const [q, answer] = lines[i];
      label(chat.querySelector('strong'), q);
      label(chat.querySelector('p'), answer);
      label(another, (main ? lines[(i + 1) % lines.length][0] : 'Ask another question') + '\u00a0→');
      label(
        chat.querySelector('small'),
        feed().source + (state.story?.recorded || fallback ? ' · Replay' : ' · Snapshot'),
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
  let restoring = false;
  function restoreFocus(element) {
    restoring = true;
    element.focus({ preventScroll: true });
    restoring = false;
  }
  function dismissChat() {
    chat.hidden = true;
    schedule();
    if (!moment.request.closest('[hidden]')) restoreFocus(moment.request);
    else if (comparison()) restoreFocus(replayBubble);
    else restoreFocus(overview() || say.hidden ? toggle : say);
  }
  function label(el, text) {
    if (el.textContent === text) return;
    el.textContent = text;
    measured.delete(el);
  }
  function fit(el, x, y, reset = false) {
    if (reset) measured.delete(el);
    if (!measured.has(el)) measured.set(el, [el.offsetWidth, el.offsetHeight]);
    const [w, h] = measured.get(el);
    const left = clamp(x - w / 2, 8, width - w - 8);
    const upper = clamp(y - h - 11, el === say ? 53 : 7, height - h - 12);
    el.style.transform = 'translate(' + left + 'px,' + upper + 'px)';
    el.style.setProperty('--tip', clamp(x - left, 16, w - 16) + 'px');
  }
  function cameraState() {
    // Let the train finish pulling away during the stop at the destination.
    return !comparison() && state.elapsed === DURATION && dwell > 0
      ? { ...state, elapsed: DURATION + dwell }
      : state;
  }
  function showComparison() {
    both.hidden = !state.onboard;
    for (const [i, track] of tracks.entries()) {
      const { n, service } = state.story.options[i];
      track.hidden = state.onboard;
      track.setAttribute('aria-label', 'Ride the ' + n + ' ' + service.toLowerCase());
    }
    canvas.setAttribute(
      'aria-label',
      state.onboard
        ? 'Jo inside the ' + choice().n + ' train.'
        : 'Union Square to City Hall. Illustrated race between the 4 express and the 6 local.',
    );
  }
  function drawComparison() {
    const { question, result } = comparison();
    const answer = state.onboard || state.elapsed >= 3.4;
    label(replayText, state.onboard ? choice().onboard : answer ? result : question);
    replayBubble.classList.toggle('answer', answer);
  }
  function changeView(index) {
    const previous = state.alt;
    touring = false;
    dwell = 0;
    finishPan();
    state.onboard = index !== undefined;
    state.alt = index ?? 0;
    if (state.onboard) {
      const { depart, arrive } = choice().row;
      const now = comparison().time(state.elapsed);
      if (now < depart || now >= arrive) state.elapsed = comparison().elapsed(depart + 15000);
    }
    dialogue();
    showComparison();
    draw();
    schedule();
    if (!reduced.matches)
      canvas.animate(
        [
          { opacity: 0.65, scale: state.onboard ? '1.035' : '1.015' },
          { opacity: 1, scale: '1' },
        ],
        { duration: 240, easing: 'ease-out' },
      );
    (state.onboard ? both : tracks[previous]).focus({ preventScroll: true });
  }
  function draw() {
    if (!width || !height) return;
    state.focus = state.story && !comparison() ? closeUp(state.elapsed) : 0;
    state.lead = lead();
    state.swap = swap;
    const position = poster.paint(cameraState(), pan?.offset);
    const close = pan?.scene.focus ? pan.scene : state;
    moment.paint(
      close,
      close === state ? pan?.offset || 0 : pan.offset + pan.side,
      swap,
      close === state ? position : [],
      fit,
    );
    const cabin = !choice()?.pickup && !comparison() && state.elapsed >= 7.8 && state.elapsed < 11.75;
    world.classList.toggle('cabin', cabin);
    const docked =
      cabin || !!comparison() || (!choice()?.pickup && state.elapsed >= 5.55 && state.elapsed < 13.3);
    const group = riders[0].parentElement;
    group.classList.toggle('docked', docked);
    if (!docked && !pan) {
      riders.forEach((button, i) => {
        const actor = poster.people.find((p) => p.rider === i);
        if (!actor) return;
        const x = clamp(actor.x, 22, width - 22);
        const h = actor.scale * 64;
        const tip = clamp(x, Math.min(width * 0.29, 115), width - Math.min(width * 0.29, 115));
        button.style.setProperty('--offset', tip - x + 'px');
        button.style.transform = 'translate(' + x + 'px,' + (actor.y - h / 2) + 'px)';
        button.style.height = h + 'px';
        button.classList.toggle(
          'speaking',
          (overview() ? touring && lead() === i : state.person === i) && state.elapsed < 2.65,
        );
      });
    }
    if (pan) {
      const oldLeft = pan.offset < -0.955 || pan.offset > 0.045;
      const oldRight = pan.offset < -0.045 || pan.offset > 0.955;
      const brand = oldLeft ? pan.scene.city : state.city,
        action = oldRight ? pan.scene.city : state.city;
      if (document.body.dataset.brand !== brand) document.body.dataset.brand = brand;
      if (document.body.dataset.action !== action) document.body.dataset.action = action;
      adjacent.paint(pan.scene, pan.offset + pan.side);
      poster.divider(pan.offset + (pan.side > 0 ? 1 : 0));
      world.style.setProperty('--track-x', pan.offset * width + 'px');
      world.style.setProperty('--track-opacity', Math.max(0, 1 - Math.abs(pan.offset) * 5));
    }
    if (comparison()) return drawComparison();
    if (overview()) {
      position.forEach(([x, y], i) => {
        if (!buttons[i].hidden && !touring) fit(buttons[i], x, y);
      });
      return;
    }
    const [x, y, opacity = 0] = position;
    const tm = state.elapsed,
      op = choice();
    const photo = state.person === 3 && tm >= 15.8;
    shutter.hidden = !photo;
    const [, place, question] = scene().riders[state.person];
    const destination = state.person === 3 ? 'Grand Central' : place;
    const subway = state.city === 'nyc';
    const stage = tm < 5.45 ? 0 : tm < 7.8 ? 1 : tm < 11.75 ? 2 : 3;
    const answering = (tm >= 2.7 && stage === 0) || (tm >= 9.4 && stage === 2);
    const lines = speech();
    // Leave boarding and arrival to the illustration.
    say.classList.toggle('opening', stage === 0 && tm < 2.7);
    say.hidden = photo || (state.focus > 0 && tm >= 0.48) || (touring && (stage === 1 || stage === 3));
    let phase, line;
    if (tm < 2.7 || !op) {
      phase = scene().station;
      line = op?.demo?.q || lines?.q || question;
      if (!op) phase = 'Checking ' + feed().source + '…';
    } else if (stage === 0) {
      phase = 'Transit MCP';
      line = lines.tip;
    } else if (stage === 1) {
      phase = op.pickup
        ? 'At the stop'
        : tm < 6.75
          ? 'Boarding the ' + op.n
          : tm < 7.38
            ? 'Doors closing'
            : 'Leaving the station';
      line = op.pickup
        ? lines.tip
        : tm < 6.75
          ? 'That’s ' + (state.person === 3 ? 'our' : 'my') + ' train.'
          : tm < 7.38
            ? 'Doors closing…'
            : 'Off we go!';
    } else if (stage === 2) {
      phase = op.pickup ? 'Pickup message' : answering ? 'Reply on the ' + op.n : 'On the ' + op.n;
      line = answering ? lines.reply : lines.ask;
    } else {
      phase = subway ? destination + ' · ' + op.in : 'End of ride';
      line = op.end;
    }
    label(say, line);
    say.classList.toggle('answer', answering);
    say.style.setProperty('--speech-opacity', opacity * (1 - Math.min(1, state.focus * 1.8)));
    if (photo || !say.hidden) fit(photo ? shutter : say, x, y);
    if (+scrub.value !== Math.round(tm * 10)) scrub.value = Math.round(tm * 10);
    if (scrub.getAttribute('aria-valuetext') !== phase) {
      scrub.setAttribute('aria-valuetext', phase);
      legs.forEach((leg, i) => {
        if (stage === i) leg.setAttribute('aria-current', 'step');
        else leg.removeAttribute('aria-current');
      });
    }
  }
  function resize() {
    width = world.clientWidth;
    height = world.clientHeight;
    if (!width || !height) return;
    poster.resize();

    if (pan) adjacent.resize();
    measured.clear();
    if (!chat.hidden) fit(chat, width / 2, height * 0.72);
    draw();
    if (panel.classList.contains('brief')) positionReading();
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
    if (swap < 1) {
      swap = Math.min(1, swap + delta / 1.9);
    } else if (overview()) {
      dwell += delta;
      if (touring && dwell >= INTRO) {
        // Hold one snapshot for the ride, even if the board refreshes mid-story.
        const rows = currentReadings();
        const story = makeStory(state.city, lead(), rows);
        return select(state.city, lead(), false, story);
      }
    } else if (state.elapsed >= DURATION) {
      if (!touring) {
        if (comparison()) {
          state.elapsed = state.onboard ? comparison().elapsed(choice().row.depart) : 0;
          return schedule();
        }
        paused = true;
        return schedule();
      }
      dwell += delta;
      if (dwell >= ARRIVAL) return advanceCity();
      if (dwell > ARRIVAL - 0.42 && !reduced.matches) {
        world.style.setProperty('--departure', (ARRIVAL - dwell) / 0.42);
      }
    } else if (comparison()) {
      state.elapsed = Math.min(DURATION, state.elapsed + delta);
    } else {
      // Give longer questions and answers time to read without slowing
      // traffic or the rest of the platform. Start the ride with its reading.
      const tm = state.elapsed;
      const op = speech();
      if (op) {
        let speed = 1;
        if (tm >= 2.65 && tm < 5.05 && state.focus > 0.74) speed = 0.36;
        else if ((tm > 5.25 && tm < 7.8) || (tm > 11.75 && tm < 13.1) || (state.person === 3 && tm > 13.1))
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
    if (city === 'nyc') lap = 1 - lap;
    select(city);
  }
  function schedule() {
    cancelAnimationFrame(frame);
    last = performance.now();
    $('#scene').classList.toggle('touring', touring);
    const stopped = paused || !chat.hidden || !panel.hidden;
    const cityMode = touring || (overview() && reduced.matches);
    storySection.hidden = touring || overview() || !!comparison();
    back.hidden = touring || overview();
    toggle.classList.toggle('paused', stopped);
    toggle.title =
      (stopped ? 'Play ' : 'Pause ') + (cityMode ? 'city tour' : overview() ? 'station' : 'journey');
    toggle.setAttribute('aria-label', toggle.title);
    resume.hidden = cityMode;
    const active = visible && !stopped && !document.hidden && !dialog.open && !souvenir.open;
    if (active) frame = requestAnimationFrame(tick);
    for (const el of [$('.conversation'), $('.response')])
      el.setAttribute('aria-live', touring ? 'off' : 'polite');
  }
  function positionReading() {
    const answer = moment.answer.getBoundingClientRect();
    const bounds = world.getBoundingClientRect();
    const tip = parseFloat(moment.answer.style.getPropertyValue('--tip'));
    fit(panel, answer.left - bounds.left + tip, answer.bottom - bounds.top + 11, true);
  }
  function showPanel(view) {
    const open = !!view;
    const brief = view === 'reply';
    const details = brief || view === 'trains';
    place.setAttribute('aria-expanded', String(view === 'city'));
    panel.hidden = !open;
    panel.classList.toggle('brief', brief);
    panel.style.removeProperty('transform');
    disclose(details);
    if (open) {
      chat.hidden = true;
      if (details) {
        const op = (!state.onboard && comparison()?.first) || choice();
        const when = state.story.recorded ? state.story.date : localTime(op.row.updated, feed().zone, true);
        label(stamp, brief ? readingLabel() : readingLabel() + ' · ' + when);
        showReadings($('.sources'), state.story, op.row, feed(), brief);
        $('.all-trains').hidden = !brief;
        $('.conversation').open = false;
        if (brief) positionReading();
      }
      panel.scrollTop = 0;
      $('.panel-close').focus({ preventScroll: true });
    }
    schedule();
  }
  function readingLabel() {
    return feed().source + (state.story.recorded ? ' · Replay' : ' · Snapshot');
  }
  function disclose(open) {
    data.setAttribute('aria-expanded', String(open));
    moment.answer.setAttribute('aria-expanded', String(open));
    replayBubble.setAttribute('aria-expanded', String(open && !!comparison()));
    lookup.hidden = !open;
    label(data.querySelector('span'), open ? '−' : '+');
  }
  function dialogue() {
    const race = !state.onboard && comparison();
    const op = race ? race.first : choice();
    const [, , question] = scene().riders[state.person];
    const loading = !op;
    label($('.conversation h2'), asking ? op.ask : race?.question || op?.q || question);
    label(
      $('.conversation p'),
      asking ? op.reply : op?.text || 'Checking ' + feed().source + ' through Transit MCP…',
    );
    label(
      aboard,
      asking
        ? op?.pickup
          ? 'Continue →'
          : 'Continue ride →'
        : op?.pickup
          ? 'What do I text her?'
          : 'Ask on board ↗',
    );
    label(legs[0], state.person === 0 || state.person === 3 ? 'Street' : 'Platform');
    label(legs[1], op?.pickup ? 'At the stop' : 'Board');
    label(legs[2], op?.pickup ? 'Text her' : 'On board');
    label(legs[3], op?.pickup ? 'Pickup' : state.person === 3 ? 'Sightseeing' : 'Arrive');
    $('.drive').hidden = $('.legs').hidden = scrub.hidden = data.hidden = loading;
    if (loading) {
      label(stamp, 'Checking ' + feed().source + '…');
      return;
    }
    branch.hidden = state.story.options.length < 2;
    label(branch, op.prompt);
    label($('.conversation summary'), 'What ' + scene().riders[state.person][0] + ' asked');
    label(stamp, readingLabel());
    label($('.all-trains'), state.story.rows.length > state.story.options.length ? 'All trains' : 'Details');
  }
  function update(rows, loading) {
    state.readings = rows;
    if (overview() && touring && !loading) {
      state.preview = makeStory(state.city, lead(), rows).options[0];
      const preview = state.preview.demo?.q || state.preview.q;
      label(buttons[lead()].querySelector('strong'), preview);
      buttons[lead()].setAttribute('aria-label', preview);
    }
    if (!overview() && !state.story && !loading) {
      state.story = makeStory(state.city, state.person, rows);
      dialogue();
    }
    draw();
  }
  function finishPan() {
    pan = null;
    delete document.body.dataset.brand;
    delete document.body.dataset.action;
    world.classList.remove('panning');
    world.style.removeProperty('--track-x');
    world.style.removeProperty('--track-opacity');
    world.style.removeProperty('--departure');
  }

  function showQuestions() {
    questions.classList.toggle('single', touring);
    buttons.forEach((button, i) => {
      button.hidden = touring && i !== lead();
      measured.delete(button);
    });
  }
  function select(city, person = -1, manual = false, story = null) {
    hoverRider(null);
    chat.hidden = true;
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
    swap = 1;
    const elapsed = manual && reduced.matches && person >= 0 && !story?.comparison ? 3.7 : 0;
    // An autoplay story inherits the station board, including its live race pair.
    if (!story || manual) state.readings = [];
    if (city !== state.city) state.cityTime = 0;
    Object.assign(state, { city, person, story, alt: 0, elapsed, onboard: false, preview: null });
    document.body.dataset.city = city;
    $('#scene').classList.toggle('overview', overview());
    dwell = pan ? -duration : 0;
    asking = false;
    touring = !manual;
    const home = overview();
    world.classList.toggle('pickup', city === 'bay' && person === 1);
    world.classList.toggle('race', !!comparison());
    const comparing = !!comparison();
    $('#scene').classList.toggle('comparing', comparing);
    paused = manual && reduced.matches;
    disclose(false);
    questions.hidden = !home;
    watch.hidden = city !== 'nyc' || comparing;
    compareRide.hidden = city !== 'nyc' || person !== 2 || comparing;
    next.hidden = person !== 3;
    label(next, nextCity().textContent + ' →');
    shutter.hidden = true;
    say.hidden = home || comparing;
    const active = cities.find((btn) => btn.dataset.city === city);
    label($('.city-name'), { nyc: 'New York', dc: 'Washington, DC', bay: 'San Francisco' }[city]);
    label($('.city-code'), active.dataset.short);
    place.setAttribute('aria-label', active.dataset.short + ', ' + active.textContent);
    canvas.setAttribute(
      'aria-label',
      active.textContent + ' · Illustrated street and rail platforms at ' + scene().station,
    );
    cities.forEach((btn) => btn.setAttribute('aria-pressed', String(city === btn.dataset.city)));
    scene().riders.forEach(([name, place, q], i) => {
      label(riders[i].querySelector('span'), name);
      riders[i].setAttribute('aria-label', name);
      riders[i].querySelector('span').dataset.question = q;
      riders[i].setAttribute('aria-description', q);
      riders[i].setAttribute('aria-pressed', String(person === i));
      buttons[i].setAttribute('aria-label', name + ' · ' + place + ' · ' + q);
      label(buttons[i].querySelector('span'), name + ' · ' + place);
      label(buttons[i].querySelector('strong'), q);
    });
    if (home) {
      showQuestions();
    } else {
      dialogue();
      if (comparing) showComparison();
    }
    resize();
    if (!story || manual) showTrip(city, boardRider());
    showPanel(null);
  }
  function seek(seconds, play = false) {
    if (!state.story) return;
    swap = 1;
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
    // Capture the station and its riders without the interface controls.
    const w = canvas.width,
      h = Math.round(canvas.height * 0.94);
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
        const scene = { city, person: -1, elapsed: 0, cityTime: 0, lead: demos[city][lap] };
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
          if (touring) select(city);
          else visit(city);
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

  // Autoplay never fills browser history. Explicit explorations get a link.
  // Back restores the exact frozen reading, even if the live board has changed.
  function route(city, person) {
    const name = scenes[city].riders[person]?.[0];
    return '#' + city + (name ? '/' + name.toLowerCase().replace(' & ', '-') : '');
  }
  function remember() {
    if (comparison()) return;
    const { city, person, cityTime, story, elapsed, alt } = state;
    history.replaceState(
      { trip: { city, person, cityTime, story, elapsed, alt, touring, paused, lap, dwell, asking } },
      '',
    );
  }
  function takeOver() {
    if (touring && !location.hash) {
      remember();
      history.pushState(null, '', route(state.city, state.person));
    }
    touring = false;
  }
  function visit(city, person = -1) {
    remember();
    const hash = route(city, person);
    if (location.hash !== hash) history.pushState(null, '', hash);
    select(city, person, true);
    remember();
  }
  function restoreTrip(saved) {
    const city = location.hash.slice(1).split('/')[0];
    if (saved && Object.hasOwn(scenes, saved.city)) {
      lap = saved.lap;
      select(saved.city, saved.person, !saved.touring, saved.story);
      finishPan();
      Object.assign(state, { elapsed: saved.elapsed, cityTime: saved.cityTime, alt: saved.alt });
      paused = saved.paused;
      asking = saved.asking;
      dwell = saved.dwell;
      if (!overview()) dialogue();
      else showQuestions();
      showTrip(state.city, boardRider());
      draw();
      schedule();
    } else if (Object.hasOwn(scenes, city)) {
      const i = scenes[city].riders.findIndex((_, i) => route(city, i) === location.hash);
      select(city, i, true);
    } else select('nyc', -1, reduced.matches);
  }

  function start() {
    enableSwipes();
    $('.skip-city').onclick = () => {
      if (touring) advanceCity();
      else visit(nextCity().dataset.city);
    };
    place.onclick = () => showPanel(panel.hidden || !lookup.hidden ? 'city' : null);
    const closePanel = () => {
      const trigger = lookup.hidden
        ? place
        : comparison()
          ? replayBubble
          : state.focus > 0.68
            ? moment.answer
            : data;
      showPanel(null);
      restoreFocus(trigger);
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
      else if (state.onboard) changeView();
      else if (comparison()) back.click();
      else if (!overview()) back.click();
    });
    document.addEventListener(
      'click',
      (event) => {
        if (
          !panel.hidden &&
          !event.target.closest(
            '#trip-panel, .place, .data, .tour, .playback, .replay-bubble, .moment .answer',
          )
        ) {
          showPanel(null);
          if (event.target === world) event.stopPropagation();
        }
        if (
          !chat.hidden &&
          !world.contains(event.target) &&
          !tour.contains(event.target) &&
          !event.target.closest('[data-open-install],dialog')
        ) {
          chat.hidden = true;
          schedule();
        }
      },
      true,
    );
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
    moment.answer.onclick = () => showPanel('reply');
    $('.all-trains').onclick = () => showPanel('trains');
    moment.request.onclick = () => {
      const target = poster.people.find((p) => p.rider === state.person);
      askPassenger(target || { rider: state.person, x: width * 0.52, y: height * 0.66, scale: 0 });
    };
    moment.choose.onclick = () => {
      takeOver();
      if (state.story.options.length < 2) return aboard.click();
      state.alt = 1 - state.alt;
      asking = false;
      paused = reduced.matches;
      swap = paused ? 1 : 0;
      state.elapsed = 3.75;
      remember();
      dialogue();
      draw();
      schedule();
    };
    world.addEventListener('click', (event) => {
      if (event.target !== world) return;
      if (!chat.hidden) return dismissChat();
      const target = targetAt(event);
      if (!target) return;
      if (target.rider >= 0 && target.rider !== state.person) riders[target.rider].click();
      else askPassenger(target);
    });
    watch.onclick = compareRide.onclick = () => {
      select('nyc', 2, true, cityHallComparison(boardRider() === 2 ? currentReadings() : []));
      if (world.getBoundingClientRect().top < 0)
        world.scrollIntoView({ behavior: reduced.matches ? 'instant' : 'smooth', block: 'nearest' });
      tracks[0].focus({ preventScroll: true });
    };
    tracks.forEach((track, index) => (track.onclick = () => changeView(index)));
    both.onclick = () => changeView();
    replayBubble.onclick = () => showPanel('trains');
    next.onclick = () => {
      visit(nextCity().dataset.city, 3);
      back.focus({ preventScroll: true });
    };
    $('#scene').hidden = tour.hidden = false;
    riders.forEach((rider, i) => {
      rider.onclick = () => {
        if (state.person !== i || comparison()) return visit(state.city, i);
        // Keep the same reading and camera even halfway through a zoom.
        takeOver();
        paused = true;
        remember();
        chat.hidden = true;
        showPanel(null);
        dialogue();
        draw();
      };
      buttons[i].onclick = () => {
        rider.click();
        rider.focus({ preventScroll: true });
      };
    });
    restoreTrip();
    window.addEventListener('popstate', (event) => restoreTrip(event.state?.trip));
    for (const btn of cities) {
      btn.onclick = () => {
        visit(btn.dataset.city);
        restoreFocus(place);
      };
    }
    back.onclick = () => {
      const i = state.person;
      visit(state.city);
      buttons[i].focus({ preventScroll: true });
    };
    data.onclick = () => showPanel(lookup.hidden ? 'trains' : null);
    branch.onclick = () => {
      state.alt = 1 - state.alt;
      seek(0, !reduced.matches);
    };
    $('.restart').onclick = () => seek(0, true);
    aboard.onclick = () => {
      if (asking) return seek(state.elapsed, true);
      swap = 1;
      touring = false;
      asking = true;
      paused = true;
      state.elapsed = 9.6;
      remember();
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
      if (location.hash.startsWith('#' + state.city))
        history.replaceState(null, '', location.pathname + location.search);
      chat.hidden = true;
      showPanel(null);
      if (state.elapsed >= DURATION) {
        advanceCity();
      } else {
        touring = true;
        paused = asking = false;
        dwell = 0;
        disclose(false);
        if (overview()) {
          showQuestions();
          showTrip(state.city, lead());
          draw();
        } else dialogue();
        schedule();
      }
      toggle.focus({ preventScroll: true });
    }
    resume.onclick = resumeTour;
    toggle.onclick = () => {
      if (!chat.hidden) return dismissChat();
      if (!panel.hidden) return showPanel(null);
      if (overview() && !touring && reduced.matches) return resumeTour();
      if (!touring && !comparison() && state.elapsed === DURATION) return seek(0, true);
      if (asking) return seek(state.elapsed, true);
      paused = !paused;
      schedule();
    };
    // Keep transient controls on screen while someone is using the keyboard.
    for (const el of [questions, shutter, $('.riders'), $('.comparison'), $('.moment')]) {
      el.addEventListener('focusin', (event) => {
        if (restoring || !event.target.matches(':focus-visible')) return;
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
    document.addEventListener('visibilitychange', schedule);
    reduced.addEventListener('change', () => {
      if (reduced.matches) {
        paused = true;
        swap = 1;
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
    prompt() {
      const op = choice() || state.preview;
      const context =
        state.city === 'nyc'
          ? 'Union Square, New York City'
          : state.city === 'dc'
            ? 'Smithsonian, Washington DC'
            : 'N Judah, San Francisco';
      const question = comparison()?.question || op?.demo?.q || op?.q || scene().riders[boardRider()][2];
      const original = state.alt && !comparison() && state.story?.options[0];
      const leadIn = original ? original.demo?.q || original.q : '';
      const follow = !chat.hidden
        ? chat.querySelector('strong').textContent
        : asking || (state.elapsed >= 7.8 && state.elapsed < 11.75)
          ? op?.demo?.ask || op?.ask
          : null;
      return { context, question, follow, leadIn };
    },
    ride(reading) {
      const person = boardRider();
      select(state.city, person, true, makeStory(state.city, person, [reading]));
      window.scrollTo({ top: 0, behavior: reduced.matches ? 'instant' : 'smooth' });
      back.focus({ preventScroll: true });
    },
    visibility(inView) {
      visible = inView;
      schedule();
    },
  };
}
