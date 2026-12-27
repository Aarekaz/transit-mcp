import { expect, test, type Route } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:4179', timezoneId: 'Asia/Tokyo' });

const now = new Date('2026-12-12T17:40:00Z');
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

function departure(routeName: string, depart: number, arrive: number, stops: number) {
  return {
    feedId: 'mta_subway',
    status: 'realtime',
    routeName,
    tripInstanceRef: routeName + depart,
    predictedTime: at(depart),
    stopSequence: 5,
    arrival: { predictedTime: at(arrive), stopSequence: 5 + stops },
  };
}

const subway = {
  status: 'realtime',
  sources: [{ feedId: 'mta_subway', kind: 'trip_updates', producerTimestamp: at(-1) }],
  departures: [
    departure('4', -1, 3, 1),
    { ...departure('5', 1, 5, 1), status: 'scheduled_only' },
    { ...departure('6', 2, 7, 4), arrival: { scheduledTime: at(7), predictedTime: null } },
    departure('4', 9, 15, 4),
    departure('5', 10, 14, 1),
  ],
};

function reply(route: Route, structuredContent: unknown, stream = false) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent } });
  return stream
    ? route.fulfill({
        contentType: 'text/event-stream',
        body: 'event: message\r\ndata: ' + body + '\r\n\r\n',
      })
    : route.fulfill({ contentType: 'application/json', body });
}

test('the compact board uses New York time and lets you ride a specific train with its actual stop pattern', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(now);
  await page.route('**/mcp', (route) => reply(route, subway));
  const request = page.waitForRequest('**/mcp');
  await page.goto('/');
  await page.locator('.place').click();
  expect((await request).postDataJSON().params).toMatchObject({
    name: 'get_departures',
    arguments: { stop: 'Union Square', toStop: 'Grand Central' },
  });
  const rows = page.getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Uptown local');
  await expect(rows.first()).toContainText('12:49 PM → 12:55 PM');
  await expect(rows.last()).toContainText('Uptown express');
  await expect(rows.last()).toContainText('12:50 PM → 12:54 PM');
  await rows.last().getByRole('button').click();
  await page.locator('.data').click();
  await expect(page.locator('.conversation')).toBeVisible();
  await expect(page.locator('.conversation')).toContainText('12:50:00 PM');
  await expect(page.locator('.conversation')).toContainText('12:54:00 PM');
  await expect(page.getByRole('button', { name: 'Resume tour' })).toBeVisible();
  await page.getByRole('button', { name: 'All riders' }).click();
  await page.locator('.place').click();
  await expect(rows).toHaveCount(2);
});

test('switches regions on mobile and preserves boarding status and vehicle observation times', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.clock.setFixedTime(now);
  await page.route('**/mcp', (route) => {
    const params = route.request().postDataJSON().params;
    if (params.name === 'get_station_predictions')
      return reply(
        route,
        {
          station: params.arguments.stationName,
          predictions: [
            { line: 'SV', destination: 'Ashburn', minutesAway: null, arrivalStatus: 'DELAYED' },
            { line: 'BL', destination: 'Downtown Largo', minutesAway: null, arrivalStatus: 'BOARDING' },
            { line: 'OR', destination: 'NewCrlton', minutesAway: 3, arrivalStatus: 'ARRIVING' },
          ],
        },
        true,
      );
    if (params.name === 'get_vehicle_status')
      return reply(route, {
        status: 'realtime',
        vehicles: [
          { routeName: 'N', trainId: '111', stopStatus: 'stopped_at', stopName: 'Old', observedAt: at(-8) },
          {
            routeName: 'N',
            trainId: '2114',
            stopStatus: 'incoming_at',
            stopName: 'Duboce Park',
            observedAt: at(-2),
          },
          {
            routeName: 'N',
            trainId: '2090',
            stopStatus: 'stopped_at',
            stopName: 'Ocean Beach',
            observedAt: at(-3),
          },
        ],
      });
    return reply(route, subway);
  });
  await page.goto('/');
  const picker = page.getByRole('button', { name: /NYC, New York/ });
  await expect(page.getByRole('navigation')).toHaveText(/Transit MCP\s*Connect/);
  await expect(page.locator('.regions')).toBeHidden();
  await picker.click();
  await expect(page.locator('.regions [aria-pressed=true]')).toHaveAccessibleName('New York');
  await page.getByRole('button', { name: /Washington DC/ }).click();
  await expect(page.locator('.place')).toBeFocused();
  await expect(page.locator('.regions')).toBeHidden();
  await page.locator('.place').click();
  await expect(page.getByRole('heading', { name: /Smithsonian/ })).toBeVisible();
  const rows = page.getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Downtown Largo');
  await expect(rows.first()).toContainText('Boarding');
  await rows.last().getByRole('button').click();
  await page.locator('.data').click();
  await expect(page.locator('.conversation')).toContainText('New Carrollton is due in 3 minutes');
  await page.locator('.place').click();
  await page.getByRole('button', { name: /SF Bay Area/ }).click();
  await page.locator('.place').click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('approaching Duboce Park');
  await expect(rows.first()).toContainText('#2114');
  await expect(page.locator('#updated')).toContainText('9:38 AM PST');
  await rows.last().getByRole('button').click();
  await page.locator('.data').click();
  await expect(page.locator('.conversation')).toContainText('9:37 AM PST');
  await expect(page.locator('.conversation')).toContainText('#2090 stopped at Ocean Beach');
  await expect(page.locator('.place')).toHaveAccessibleName(/SF Bay Area/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('a slow response from the previous region cannot replace the current board', async ({ page }) => {
  await page.clock.setFixedTime(now);
  let pending: Route | undefined;
  await page.route('**/mcp', (route) => {
    if (route.request().postDataJSON().params.name === 'get_departures') {
      pending = route;
      return;
    }
    return reply(route, { station: 'D02', predictions: [] });
  });
  await page.goto('/');
  await page.locator('.place').click();
  await expect.poll(() => Boolean(pending)).toBe(true);
  const aborted = page.waitForEvent('requestfailed', (req) => req === pending?.request());
  await page.getByRole('button', { name: /Washington DC/ }).click();
  await reply(pending!, subway);
  await aborted;
  await page.locator('.place').click();
  await expect(page.getByRole('status')).toContainText('no live arrivals for Smithsonian');
  await expect(page.getByRole('list')).toHaveCount(0);
});

test('the tour pauses and loops through six distinct rides, zooming in and back out to board', async ({
  page,
}) => {
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await page.route('**/mcp', (route) => reply(route, { status: 'unavailable', predictions: [] }));
  await page.goto('/');
  const selected = page.locator('.place');
  const view = page.locator('.world canvas').first();
  const platform = () =>
    view.evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')!;
      return [...ctx.getImageData(0, canvas.height * 0.6, 200, 1).data];
    });
  await expect(page.locator('.questions button:visible')).toHaveCount(1);
  await page.clock.runFor(60);
  const start = await platform();
  await page.clock.fastForward(800);
  expect(await platform()).not.toEqual(start);
  await page.getByRole('button', { name: 'Pause city tour' }).click();
  const stopped = await platform();
  await page.clock.fastForward(15_000);
  expect(await platform()).toEqual(stopped);
  await expect(selected).toHaveAccessibleName(/New York/);
  await page.getByRole('button', { name: 'Play city tour' }).click();
  await page.clock.runFor(60);
  const rider = page.locator('.riders [aria-pressed=true]');
  for (const [city, name, station] of [
    ['New York', 'Jo', 'City Hall'],
    ['Washington DC', 'Ana & Kit', 'Smithsonian'],
    ['SF Bay Area', 'Kai', 'N Judah'],
    ['New York', 'Maya', 'Grand Central'],
    ['Washington DC', 'Nina', 'Smithsonian'],
    ['SF Bay Area', 'Leo', 'N Judah'],
  ] as const) {
    await expect(selected).toHaveAccessibleName(new RegExp(city));
    await expect(page.locator('#board-title')).toContainText(station);
    await page.clock.fastForward(6100);
    await expect(rider).toHaveAccessibleName(name);
    await expect(page.locator('.stamp')).toBeHidden();
    await expect(page.locator('.say')).toBeVisible();
    await page.clock.fastForward(3700);
    await expect(page.locator('.moment .request')).toBeVisible();
    await expect(page.locator('.moment .answer')).toContainText('Replay');
    await expect(page.locator('.moment .choose')).toBeVisible();
    await expect(page.locator('.say')).toBeHidden();
    await expect(page.locator('#scene')).not.toHaveText(/\d:\d\d/, { useInnerText: true });
    if (name === 'Jo') await expect(page.locator('.moment .answer')).toContainText('Take the 5');
    await page.clock.fastForward(9100);
    await expect(page.locator('.scrub')).toHaveAttribute(
      'aria-valuetext',
      name === 'Kai' ? 'At the stop' : 'Doors closing',
    );
    await expect(page.locator('.moment')).toBeHidden();
    await expect(page.locator('.say')).toBeHidden();
    await page.clock.fastForward(2600);
    await expect(page.locator('.scrub')).toHaveAttribute(
      'aria-valuetext',
      name === 'Kai' ? 'Pickup message' : /On the/,
    );
    await page.clock.fastForward(16000);
    await expect(page.locator('.legs button').last()).toHaveAttribute('aria-current', 'step');
    if (name === 'Ana & Kit') await expect(page.locator('.shutter')).toBeVisible();
    await page.clock.fastForward(2700);
  }
  await expect(selected).toHaveAccessibleName(/New York/);
  await page.clock.fastForward(6100);
  await expect(rider).toHaveAccessibleName('Jo');
});

test('the local can beat the express using live predictions, with exact times available on tap', async ({
  page,
}) => {
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 500));
  await page.route('**/mcp', (route) =>
    reply(route, { ...subway, departures: [departure('6', 2, 7, 5), departure('4', 5, 9, 1)] }),
  );
  await page.goto('/');
  await expect(page.locator('.board')).toContainText('12:47 PM');
  await page.clock.fastForward(4000);
  await page.clock.fastForward(4000);
  await expect(page.locator('.moment .answer')).toContainText('Take the 6');
  await expect(page.locator('#scene')).not.toHaveText(/\d:\d\d/, { useInnerText: true });
  await page.locator('.moment .answer').click();
  await expect(page.locator('.stamp')).toContainText('Snapshot');
  await expect(page.locator('.moment .request')).toBeVisible();
  await expect(page.locator('.sources')).toContainText('12:47 PM', { useInnerText: true });
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(page.locator('#readings [aria-current]')).toContainText('12:47:00 PM');
  await expect(page.locator('.sources')).toContainText('12:49:00 PM');
});

test('on mobile a replay compares only Jo’s two trains until the full board is requested', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 667 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.route('**/mcp', (route) => reply(route, { status: 'unavailable' }));
  await page.goto('/#nyc/jo');
  const answer = page.locator('.moment .answer');
  await answer.click();
  const panel = page.getByRole('region', { name: 'Trip details' });
  await expect(page.locator('.moment .request')).toBeVisible();
  await expect(panel.locator('.stamp')).toHaveText('MTA · Replay');
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  await expect(panel.locator('tbody b')).toHaveText(['5', '4']);
  await expect(panel.locator('tbody tr')).toHaveText([/11:32\sAM/, /11:36\sAM/], { useInnerText: true });
  await expect(panel.locator('.conversation')).toBeHidden();
  const box = (await panel.boundingBox())!;
  expect(box.height).toBeLessThan(667 / 4);
  expect(box.y + box.height).toBeLessThan((await page.locator('.riders [aria-pressed=true]').boundingBox())!.y);

  await page.getByRole('button', { name: 'All trains' }).click();
  await expect(panel.locator('tbody tr')).toHaveCount(6);
  await expect(panel.locator('[aria-current]')).toContainText('11:32:37 AM');
  await expect(panel.locator('.conversation p')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(answer).toBeFocused();
});

test('take over Jo’s live ride in place, ask about the local, and keep the same live board for the race', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 500));
  await page.route('**/mcp', (route) =>
    reply(route, {
      ...subway,
      departures: [departure('5', 3, 7, 1), departure('6', 4, 10, 5), departure('4', 7, 11, 1)],
    }),
  );
  await page.goto('/');
  await expect(page.locator('.board')).toContainText('12:47 PM');
  await page.clock.fastForward(4000);
  await page.clock.fastForward(3600);
  const liveAnswer = page.locator('.moment .answer');
  await expect(liveAnswer).toContainText('Take the 5');
  await liveAnswer.click();
  await expect(page.locator('.stamp')).toContainText('Snapshot');
  await page.keyboard.press('Escape');
  await expect(liveAnswer).toBeFocused();
  await expect(page.getByRole('button', { name: 'Pause city tour' })).toBeVisible();
  await page.locator('.riders [aria-pressed=true]').click();
  await page.clock.fastForward(30_000);
  await expect(liveAnswer).toContainText('Take the 5');
  await expect(page.locator('.moment .choose')).toBeInViewport();
  await page.locator('.moment .choose').click();
  await page.clock.fastForward(2100);
  await expect(page.locator('.moment .request')).toHaveText('What about the 6?');
  await expect(liveAnswer).toContainText('3 min later');
  await liveAnswer.click();
  await expect(page.locator('#readings [aria-current]')).toContainText('12:50 PM', { useInnerText: true });
  await page.getByRole('button', { name: 'All trains' }).click();
  await expect(page.locator('#readings [aria-current]')).toContainText('12:50:00 PM');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Resume tour' }).click();
  await page.locator('.place').click();
  await page.locator('.watch').click();
  await page.clock.fastForward(4000);
  await expect(page.locator('.replay-bubble')).toContainText('Take the 6');
  await expect(page.locator('.stamp')).toContainText('Snapshot');
});

test('dragging previews a moving neighbor, commits on release and keeps the tour running', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await page.route('**/mcp', (route) => reply(route, { status: 'unavailable' }));
  await page.goto('/');
  await page.clock.runFor(80);
  const world = page.locator('.world');
  const selected = page.locator('.place');
  const y = (await world.boundingBox())!.y + 16;
  const drag = async (start: number, end: number) => {
    await page.mouse.move(start, y);
    await page.mouse.down();
    await page.mouse.move(end, y, { steps: 4 });
    await page.clock.fastForward(120);
  };
  await drag(280, 252);
  await page.mouse.up();
  await page.clock.fastForward(420);
  await expect(selected).toHaveAccessibleName(/New York/);
  await expect(page.locator('.chat')).toBeHidden();

  await drag(290, 95);
  await expect(page.locator('#board-title')).toContainText('City Hall');
  const tracks = () =>
    world
      .locator('canvas')
      .first()
      .evaluate((canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext('2d')!;
        // Sample both halves of the train while the pointer is stationary.
        return [0, 0.5].map((left) => [
          ...ctx.getImageData(canvas.width * left, canvas.height * 0.6, canvas.width / 2, 1).data,
        ]);
      });
  const before = await tracks();
  await page.clock.fastForward(820);
  const after = await tracks();
  expect(after[0]).not.toEqual(before[0]);
  expect(after[1]).not.toEqual(before[1]);
  await page.mouse.up();
  await page.clock.fastForward(900);
  await expect(selected).toHaveAccessibleName(/Washington DC/);
  await expect(page.locator('#board-title')).toContainText('Smithsonian');
  await page.clock.fastForward(3400);
  await expect(page.locator('.riders [aria-pressed=true]')).toHaveAccessibleName('Ana & Kit');
  await drag(70, 245);
  await page.mouse.up();
  await page.clock.fastForward(900);
  await expect(selected).toHaveAccessibleName(/New York/);
  await expect(page.getByRole('button', { name: 'Pause city tour' })).toBeVisible();
});

test('a touch swipe starting on a speech bubble changes cities without choosing the rider', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await page.route('**/mcp', (route) => reply(route, { status: 'unavailable' }));
  await page.goto('/');
  await page.clock.runFor(80);
  // Native touch transfers implicit pointer capture from the button to the scene.
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  let bubble = (await page.locator('.questions button:visible').boundingBox())!;
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', dx: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints:
        type === 'touchEnd' ? [] : [{ x: bubble.x + bubble.width / 2 - dx, y: bubble.y + bubble.height / 2 }],
    });
  await touch('touchStart', 0);
  await touch('touchMove', 30);
  await touch('touchMove', 165);
  await touch('touchEnd', 165);
  await page.clock.fastForward(1000);
  await expect(page.locator('.place')).toHaveAccessibleName(/Washington DC/);
  await expect(page.locator('.riders [aria-pressed=true]')).toHaveCount(0);
  await expect(page.locator('.chat')).toBeHidden();
  // The close-up must travel with the station, even when the swipe begins on the answer.
  await page.clock.fastForward(3500);
  await page.clock.fastForward(3800);
  const answer = page.locator('.moment .answer');
  await expect(answer).toContainText('New Carrollton');
  bubble = (await answer.boundingBox())!;
  await touch('touchStart', 0);
  await touch('touchMove', 30);
  await touch('touchMove', 140);
  await page.clock.runFor(90);
  expect((await answer.boundingBox())!.x).toBeLessThan(bubble.x - 100);
  await touch('touchEnd', 140);
  await page.clock.fastForward(1000);
  await expect(page.locator('.place')).toHaveAccessibleName(/SF Bay Area/);
  await expect(page.locator('.moment')).toBeHidden();
  await expect(page.locator('#trip-panel')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Pause city tour' })).toBeVisible();
});

test('take over in the cabin, switch riders and cities, and resume without losing the current ride', async ({
  page,
}) => {
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 500));
  await page.route('**/mcp', (route) => reply(route, { status: 'unavailable' }));
  await page.goto('/');
  await page.clock.runFor(60);
  await page.locator('.riders').getByRole('button', { name: 'Maya' }).click();
  await expect(page.locator('.stamp')).toContainText('Replay');
  await page.getByRole('button', { name: 'Resume tour' }).click();
  await expect(page.locator('#trip-panel')).toBeHidden();
  await page.clock.fastForward(8500);
  await expect(page.locator('.scrub')).toHaveAttribute('aria-valuetext', /On the/);
  const rider = page.locator('.riders [aria-pressed=true]');
  const world = page.locator('.world');
  const bounds = (await world.boundingBox())!;
  await world.click({
    position: { x: bounds.width * 0.51 + bounds.height * (178 / 640), y: bounds.height * 0.65 },
  });
  const chat = page.getByRole('group', { name: 'Passenger questions' });
  await expect(chat).toBeVisible();
  const answer = await chat.locator('p').innerText();
  await chat.getByRole('button', { name: 'Ask another question' }).click();
  await expect(chat.locator('p')).not.toHaveText(answer);
  await page.clock.fastForward(30000);
  await page.keyboard.press('Escape');
  await expect(chat).toBeHidden();
  await expect(page.locator('.scrub')).toHaveAttribute('aria-valuetext', /On the/);
  await page.locator('.riders').getByRole('button', { name: 'Jo' }).click();
  await expect(rider).toHaveAccessibleName('Jo');
  await expect(page.locator('#board-title')).toContainText('City Hall');
  await page.getByRole('button', { name: 'Ask on board' }).click();
  await page.clock.fastForward(60000);
  await expect(rider).toHaveAccessibleName('Jo');
  await expect(page.getByRole('button', { name: 'Continue ride' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume tour' }).click();
  await expect(page.locator('.scrub')).toHaveAttribute('aria-valuetext', /Reply on the/);
  await page.clock.fastForward(9600);
  await page.clock.fastForward(2800);
  await expect(page.locator('.place')).toHaveAccessibleName(/Washington DC/);
  await page.locator('.place').click();
  await page.getByRole('button', { name: 'SF Bay Area' }).click();
  await page.clock.fastForward(40000);
  await expect(page.locator('.questions button:visible')).toHaveCount(4);
  await expect(page.locator('.place')).toHaveAccessibleName(/SF Bay Area/);
  await expect(page.getByRole('button', { name: 'Pause station' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume tour' }).click();
  await page.clock.fastForward(3500);
  await expect(rider).toHaveAccessibleName('Kai');
});

test('the poster and board share a request, hold the city while reading, and recover after stale results', async ({
  page,
}) => {
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 500));
  await page.setViewportSize({ width: 1280, height: 550 });
  let calls = 0;
  await page.route('**/mcp', (route) => {
    calls++;
    if (calls === 2)
      return reply(route, { ...subway, sources: [{ ...subway.sources[0], producerTimestamp: at(-4) }] });
    if (calls === 3) return route.fulfill({ status: 503 });
    return reply(route, subway);
  });
  await page.goto('/');
  await expect.poll(() => calls).toBe(1);
  await page.locator('.place').click();
  await expect(page.getByRole('list')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play city tour' })).toBeVisible();
  await page.clock.fastForward(30_000);
  await expect(page.getByRole('status')).toContainText('No live predictions');
  await expect(page.getByRole('list')).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('status')).toContainText('Couldn’t reach');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('list')).toContainText('12:55 PM');
  await page.locator('.place').click();
  // Use the wrapped mobile footer to scroll the entire scene out of view.
  await page.setViewportSize({ width: 390, height: 150 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.locator('.world')).not.toBeInViewport();
  await page.clock.runFor(100);
  await page.clock.fastForward(60_000);
  expect(calls).toBe(4);
});

test('copy the endpoint and choose a client by keyboard without leaving the page', async ({ page }) => {
  // Keep the host clipboard untouched.
  await page.addInitScript(() => {
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          copied = value;
        },
        readText: async () => copied,
      },
    });
  });
  await page.goto('/');
  const connect = page.getByRole('link', { name: 'Connect', exact: true }).first();
  await connect.click();
  await page.getByRole('button', { name: 'Copy URL' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('https://transitmcp.com/mcp');
  await page.getByRole('button', { name: 'Copy prompt for agent' }).click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain('https://transitmcp.com/mcp');
  expect(prompt).toContain('Streamable HTTP');
  expect(prompt).toContain('Verify the connection');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('link', { name: 'ChatGPT' })).toHaveAttribute(
    'href',
    /^https:\/\/chatgpt\.com\//,
  );
  expect(prompt).toContain('City Hall');
  await dialog.getByText('Manual setup').click();
  await dialog.getByRole('tab', { name: 'Cursor' }).press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: 'Codex CLI' })).toBeFocused();
  await dialog.getByRole('tabpanel').getByRole('button').click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('codex mcp add transit-mcp https://transitmcp.com/mcp');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(connect).toBeFocused();
});

test('the 4 vs 6 comparison keeps the recorded fallback separate from the live board', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 500));
  await page.route('**/mcp', (route) => reply(route, subway));
  await page.goto('/');
  await page.locator('.place').click();
  await page.getByRole('button', { name: 'Compare the 4 and 6' }).click();
  await expect(page.getByRole('slider')).toHaveCount(0);
  await expect(page.locator('.replay-bubble')).toContainText('City Hall first?');
  const local = page.getByRole('button', { name: /Ride the 6 local/ });
  const express = page.getByRole('button', { name: /Ride the 4 express/ });
  await page.clock.fastForward(6200);
  await page.getByRole('button', { name: 'Pause journey' }).click();
  await local.click();
  await expect(page.locator('.replay-bubble')).toContainText('Five stops to City Hall');
  await page.getByRole('button', { name: 'Both trains' }).click();
  await express.click();
  await expect(page.locator('.replay-bubble')).toContainText('City Hall is the next stop');
  const platform = page.locator('.world canvas');
  const frozen = await platform.screenshot();
  await page.clock.fastForward(30_000);
  expect(await platform.screenshot()).toEqual(frozen);
  await page.locator('.replay-bubble').click();
  await expect(page.locator('.stamp')).toContainText('Replay');
  await expect(page.locator('.sources')).toContainText('1:35:39 PM');
  await expect(page.locator('#readings [aria-current]')).toContainText('1:34:19 PM');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(express).toBeFocused();
  await page.locator('.place').click();
  await expect(page.locator('.board')).toContainText('12:54 PM');
  await page.keyboard.press('Escape');
  await expect(page.locator('.replay-bubble')).toContainText('Take the 4');
  await page.getByRole('button', { name: 'Resume tour' }).click();
  await page.clock.fastForward(11000);
  await page.clock.fastForward(2800);
  await expect(page.locator('.place')).toHaveAccessibleName(/Washington DC/);
});

test('Jo can change trains, see the doors close and compare recorded arrivals on board', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/mcp', (route) => reply(route, { status: 'unavailable' }));
  await page.goto('/');
  await page.locator('.riders').getByRole('button', { name: 'Jo' }).click();
  await expect(page.locator('.stamp')).toContainText('Replay');
  await page.getByRole('button', { name: 'What about the 4?' }).click();
  const slider = page.getByRole('slider');
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  const platform = page.locator('.world canvas');
  const open = await platform.screenshot();
  for (let i = 0; i < 9; i++) await slider.press('ArrowRight');
  await expect(page.locator('.scrub')).toHaveAttribute('aria-valuetext', /Doors closing/);
  expect(await platform.screenshot()).not.toEqual(open);
  await page.getByRole('button', { name: 'Ask on board' }).click();
  await expect(page.locator('.say')).toContainText('3 min 23 sec');
  await expect(page.getByText('Overhead', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Arrive' }).click();
  await expect(slider).toHaveAttribute('aria-valuetext', /City Hall/);
  await page.locator('.data').click();
  await expect(page.locator('#readings [aria-current]')).toContainText('11:36:00 AM');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '4 vs 6' }).click();
  await expect(page.getByRole('button', { name: 'Play journey' })).toBeVisible();
  await page.getByRole('button', { name: /Ride the 6 local/ }).click();
  await expect(page.locator('.replay-bubble')).toContainText('Five stops to City Hall');
  await expect(page.getByRole('button', { name: 'Play journey' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.questions button:visible')).toHaveCount(4);
  await page.locator('.place').click();
  await expect(page.getByRole('status')).toContainText('No live predictions');
});

test('tourists follow a single set of live predictions, can take photos and continue in the next city', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(now);
  await page.route('**/mcp', (route) => reply(route, subway));
  await page.goto('/');
  await page.getByRole('button', { name: /Visiting NYC/ }).click();
  await expect(page.locator('.conversation')).toContainText('12:49:00 PM');
  await page.getByRole('button', { name: 'Stop for photos?' }).click();
  await page.locator('.data').click();
  await expect(page.locator('.conversation')).toBeVisible();
  await expect(page.locator('.conversation')).toContainText('12:50:00 PM');
  await page.getByRole('button', { name: 'Sightseeing' }).click();
  await page.getByRole('button', { name: 'Take a photo' }).click();
  await expect(page.getByRole('dialog', { name: 'Travel postcard' })).toContainText('Grand Central');
  await page.keyboard.press('Escape');
  await page.locator('.next').click();
  await expect(page.locator('.conversation')).toContainText('museum');
  await page.locator('.next').click();
  await expect(page.locator('.conversation')).toContainText('San Francisco');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('selecting Jo uses City Hall predictions and compares by arrival, even when the first train leaves earlier', async ({
  page,
}) => {
  await page.clock.setFixedTime(now);
  await page.route('**/mcp', (route) => {
    const { toStop } = route.request().postDataJSON().params.arguments;
    return reply(
      route,
      toStop === 'Brooklyn Bridge–City Hall'
        ? {
            ...subway,
            departures: [departure('6', 2, 10, 5), departure('4', 4, 9, 1)],
          }
        : subway,
    );
  });
  await page.goto('/');
  await page.locator('.riders').getByRole('button', { name: 'Jo' }).click();
  await expect(page.locator('.stamp')).toContainText('Snapshot');
  await expect(page.locator('.conversation')).toContainText('The downtown 4');
  await page.getByRole('button', { name: 'Board the 6 instead' }).click();
  await expect(page.locator('.conversation')).toContainText('1 min later');
  await expect(page.locator('#board-title')).toContainText('Union Square');
});

test('a connection uses arrival order and recalculates the walk and the missed-train backup', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(now);
  await page.route('**/mcp', (route) =>
    reply(route, {
      ...subway,
      departures: [departure('6', 2, 12, 4), departure('4', 4, 10, 1), departure('5', 9, 14, 1)],
    }),
  );
  await page.goto('/');
  await page.locator('.riders').getByRole('button', { name: 'Maya' }).click();
  await expect(page.locator('.conversation')).toContainText('12:58 PM');
  await page.locator('.moment .request').click();
  const chat = page.locator('.chat');
  await expect(chat.locator('p')).toContainText('uptown 4');
  await expect(chat.locator('p')).toContainText('2 min to spare');
  await chat.getByRole('button', { name: /suitcase/ }).click();
  await expect(chat.locator('p')).toContainText('no buffer');
  await chat.getByRole('button', { name: /I missed the 4/ }).click();
  await expect(chat.locator('p')).toContainText('uptown 5');
  await expect(chat.locator('p')).toContainText('2 min late');
  await page.keyboard.press('Escape');
  await page.locator('.moment .choose').click();
  await page.locator('.aboard').click();
  await expect(page.locator('.say')).toContainText('4 min late');
});

test('coffee before daycare pickup requires a departure after the break and time to walk', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(now);
  await page.route('**/mcp', (route) =>
    reply(route, { ...subway, departures: [departure('6', 2, 6, 2), departure('6', 6, 12, 2)] }),
  );
  await page.goto('/');
  await page.locator('.riders').getByRole('button', { name: 'Eli' }).click();
  await expect(page.locator('.moment .request')).toContainText('Daycare pickup');
  await page.locator('.moment .request').click();
  await expect(page.locator('.chat p')).toContainText('5 min to spare');
  await page
    .locator('.chat')
    .getByRole('button', { name: /coffee/ })
    .click();
  await expect(page.locator('.chat p')).toContainText('12:46:00 PM');
  await expect(page.locator('.chat p')).toContainText('1 min late');
});

test('meeting a friend at Smithsonian checks the sign and only suggests a later train to the same destination', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/mcp', (route) =>
    reply(route, {
      station: 'D02',
      predictions: [
        { line: 'OR', destination: 'Vienna', minutesAway: null, arrivalStatus: 'BOARDING', cars: '6' },
        { line: 'OR', destination: 'NewCrlton', minutesAway: 2, arrivalStatus: 'ARRIVING', cars: '6' },
        { line: 'SV', destination: 'Ashburn', minutesAway: 5, arrivalStatus: 'ARRIVING', cars: '8' },
        { line: 'OR', destination: 'NewCrlton', minutesAway: 8, arrivalStatus: 'ARRIVING', cars: '8' },
      ],
    }),
  );
  await page.goto('/');
  await page.locator('.place').click();
  await page.getByRole('button', { name: 'Washington DC' }).click();
  await page.locator('.riders').getByRole('button', { name: 'Ana & Kit' }).click();
  await expect(page.locator('.moment .request')).toContainText('New Carrollton');
  await page.locator('.moment .request').click();
  await expect(page.locator('.chat p')).toContainText('Skip the one marked Vienna');
  await page.locator('.chat .another').click();
  await expect(page.locator('.chat p')).toContainText('Orange in 8 min to New Carrollton');
  await page.keyboard.press('Escape');
  await page.locator('.riders').getByRole('button', { name: 'Nina' }).click();
  await expect(page.locator('.conversation')).toContainText('8 cars');
  await page.locator('.aboard').click();
  await expect(page.locator('.say')).toContainText('how full');
});

test('the pickup text keeps the observed Muni car and stop without inventing an ETA', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(now);
  await page.route('**/mcp', (route) =>
    reply(route, {
      status: 'realtime',
      vehicles: [
        {
          routeName: 'N',
          trainId: '2114',
          stopStatus: 'incoming_at',
          stopName: 'Duboce Park',
          observedAt: at(-2),
        },
        {
          routeName: 'N',
          trainId: '2090',
          stopStatus: 'stopped_at',
          stopName: 'Ocean Beach',
          observedAt: at(-3),
        },
      ],
    }),
  );
  await page.goto('/');
  await page.locator('.place').click();
  await page.getByRole('button', { name: 'SF Bay Area' }).click();
  await page.locator('.riders').getByRole('button', { name: 'Kai' }).click();
  await expect(page.locator('.moment .request')).toContainText('Ocean Beach');
  await page.locator('.moment .request').click();
  await expect(page.locator('.chat p')).toContainText('9:37 AM PST');
  await page.locator('.chat .another').click();
  await expect(page.locator('.chat p')).toHaveText(
    '“I’ll meet you at Ocean Beach. Text me when you get off #2090.”',
  );
  await page.keyboard.press('Escape');
  await page.locator('.riders').getByRole('button', { name: 'Leo' }).click();
  await expect(page.locator('.conversation')).toContainText('2 min old');
  await expect(page.locator('.conversation')).toContainText('One location can’t show a delay');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('tapping a person on the platform opens that rider and Back restores the previous choice', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/mcp', (route) => reply(route, { status: 'unavailable' }));
  await page.goto('/');
  const world = page.locator('.world');
  const box = (await world.boundingBox())!;
  await world.click({ position: { x: box.width * 0.385, y: box.height * 0.78 } });
  await expect(page.locator('.riders [aria-pressed=true]')).toHaveAccessibleName('Jo');
  await expect(page.locator('.moment .answer')).toContainText('Take the 5');
  await page.locator('.moment .choose').click();
  await expect(page.locator('.moment .request')).toHaveText('What about the 4?');
  await page.locator('.riders').getByRole('button', { name: 'Eli' }).click();
  await expect(page.locator('.moment .request')).toContainText('Daycare pickup');
  await page.goBack();
  await expect(page.locator('.moment .request')).toHaveText('What about the 4?');
  await expect(page.locator('.riders [aria-pressed=true]')).toHaveAccessibleName('Jo');
});

test('a shared DC rider opens directly and Connect carries their question without losing the ride', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/mcp', (route) => reply(route, { status: 'unavailable' }));
  await page.goto('/#dc/ana-kit');
  await expect(page.locator('.moment .request')).toContainText('New Carrollton');
  await page.getByRole('link', { name: 'Connect', exact: true }).first().click();
  await expect(page.locator('#connect-question')).toContainText('New Carrollton');
  await expect(page.locator('#agent-prompt')).toContainText('Smithsonian');
  await expect(page.locator('#agent-prompt')).not.toContainText('Union Square');
  await page.keyboard.press('Escape');
  await expect(page.locator('.moment .request')).toContainText('New Carrollton');
  await expect(page.getByRole('button', { name: 'Play journey' })).toBeVisible();
});
