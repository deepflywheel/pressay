// Keep links to examples from the previous homepage useful.
const aliases = new Map([
  ['cleanup-filler', 'dictation'],
  ['cleanup-repetition', 'dictation'],
  ['cleanup-correction', 'commands'],
  ['cleanup-formatting', 'commands'],
  ['command-create', 'commands'],
  ['command-edit', 'commands'],
  ['command-screen', 'translation'],
]);

/** Enhance the three static examples into a single, manually controlled tab panel. */
export function mountModes(root: HTMLElement) {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('.mode-choices button')];
  const panels = [...root.querySelectorAll<HTMLElement>('.mode-panel')];

  function select(index: number) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      // All examples contribute to grid sizing, so neither tabs nor content below them move.
      panels[i]!.inert = i !== index;
    });
  }

  function followAnchor() {
    const hash = location.hash.slice(1);
    const id = aliases.get(hash) ?? hash;
    const index = panels.findIndex((panel) => panel.id === id);
    if (index < 0) return;
    select(index);
    root.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  tabs.forEach((tab, index) => {
    const panel = panels[index]!;
    tab.setAttribute('role', 'tab');
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    tab.addEventListener('click', () => select(index));
    tab.addEventListener('keydown', (event) => {
      const next = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      select(next);
      tabs[next]!.focus({ preventScroll: true });
    });
  });
  select(tabs.findIndex((tab) => tab.hasAttribute('data-default')));
  root.classList.add('interactive');
  followAnchor();
  // Browsers may scroll to a nested fragment after the deferred module has run.
  window.addEventListener('load', () => requestAnimationFrame(followAnchor), { once: true });
  window.addEventListener('hashchange', followAnchor);
}
