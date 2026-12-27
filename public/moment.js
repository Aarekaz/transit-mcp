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
      source.textContent = agency + (story.recorded ? ' · Replay ↗' : ' · Trip data ↗');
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
