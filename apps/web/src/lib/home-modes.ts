/** Keep every example in the document for readers without JavaScript. */
export function mountModes(root: HTMLElement) {
  const canvas = root.querySelector<HTMLElement>('.mode-canvas')!;
  const panels = [...root.querySelectorAll<HTMLElement>('.mode-panel')];
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('.mode-choices button')];
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function showMode(index: number) {
    tabs.forEach((tab, i) => tab.setAttribute('aria-pressed', String(index === i)));
    panels.forEach((panel, i) => {
      // Inactive panels still reserve space, so the controls never jump.
      panel.inert = i !== index;
    });
  }

  function followAnchor() {
    const target = document.getElementById(location.hash.slice(1));
    const index = panels.findIndex((panel) => panel.contains(target));
    if (index < 0 || !target) return;
    showMode(index);
    const example = [
      ...panels[index]!.querySelectorAll<HTMLButtonElement>('.mode-examples button'),
    ].find((button) => button.getAttribute('aria-controls') === target.id);
    example?.click();
    root.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => showMode(i));
  });
  // Switching examples keeps the URL. Following the same fragment again won't fire hashchange.
  const shortcut = root.querySelector<HTMLAnchorElement>('.example-link')!;
  shortcut.addEventListener('click', (event) => {
    if (
      shortcut.hash !== location.hash ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    followAnchor();
  });

  for (const panel of panels) {
    const toggle = panel.querySelector<HTMLButtonElement>('.playback');
    if (!toggle) continue;
    const options = [...panel.querySelectorAll<HTMLButtonElement>('.mode-examples button')];
    const items = [...panel.querySelectorAll<HTMLElement>('.mode-stage > article')];
    function select(index: number) {
      options.forEach((option, i) => option.setAttribute('aria-pressed', String(index === i)));
      items.forEach((item, i) => {
        item.inert = i !== index;
      });
    }
    function play(playing: boolean) {
      panel.classList.toggle('paused', !playing);
      toggle!.setAttribute('aria-label', playing ? toggle!.dataset.pause! : toggle!.dataset.play!);
    }
    options.forEach((button, i) => {
      button.addEventListener('click', () => {
        play(false);
        select(i);
      });
      button.querySelector('.rail')!.addEventListener('animationend', () => {
        if (!panel.classList.contains('paused') && button.getAttribute('aria-pressed') === 'true') {
          select((i + 1) % options.length);
        }
      });
    });
    toggle.addEventListener('click', () => play(panel.classList.contains('paused')));
    motion.addEventListener('change', () => {
      if (motion.matches) play(false);
    });
    play(!motion.matches);
    select(0);
  }
  // Let the animation clock run only while the example is on screen.
  new IntersectionObserver(
    ([entry]) => canvas.classList.toggle('in-view', (entry?.intersectionRatio ?? 0) >= 0.4),
    { threshold: 0.4 },
  ).observe(canvas);
  document.addEventListener('visibilitychange', () =>
    canvas.classList.toggle('background-tab', document.hidden),
  );
  showMode(0);
  root.classList.add('interactive');
  followAnchor();
  window.addEventListener('hashchange', followAnchor);
}
