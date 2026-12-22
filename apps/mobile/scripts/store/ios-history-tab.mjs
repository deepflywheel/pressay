import { storeLabel } from './store-label.mjs';

/** Identify the localized tab row by its touch targets, not their top padding. */
export function iosHistoryTab(elements, app) {
  const screen = elements.find((element) => element.type === 'Application')?.frame;
  if (!screen) return null;
  const tabs = ['首页', '历史记录', '词典', '账户'].map((key) => {
    const label = storeLabel(app, key);
    return elements.find(
      ({ enabled, AXLabel, frame }) =>
        enabled &&
        AXLabel === label &&
        frame.height > 40 &&
        frame.width > 0 &&
        frame.y + frame.height / 2 > screen.y + screen.height * 0.9 &&
        frame.y + frame.height <= screen.y + screen.height,
    );
  });
  if (tabs.some((tab) => !tab) || !tabs[0].traits?.includes('Selected')) return null;
  const ordered = tabs.every(({ frame }, i) =>
    i === 0
      ? true
      : Math.abs(frame.y - tabs[0].frame.y) < 1 &&
        frame.x >= tabs[i - 1].frame.x + tabs[i - 1].frame.width - 1,
  );
  return ordered ? tabs[1] : null;
}
