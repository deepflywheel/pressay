import { storeLabel } from './store-label.mjs';

/** Match the native accessibility trees against the app's localized consent text. */
export function consentLabels(app) {
  const label = (key) => storeLabel(app, key);
  return {
    disclosure: label('mobile.consent.disclosure'),
    details: label('mobile.consent.details_link'),
    action: label('同意并继续'),
    promises: ['audio', 'training', 'history'].flatMap((name) => [
      label(`mobile.consent.${name}_title`),
      label(`mobile.consent.${name}_body`),
    ]),
  };
}
