import curated from '../../src/ui/curated-localizations.json' with { type: 'json' };
import generated from '../../src/ui/generated-localizations.json' with { type: 'json' };

/** Match the native accessibility trees against the app's localized consent text. */
export function consentLabels(app) {
  const field = { 'en-US': 'en', 'zh-CN': 'zhCN', 'zh-TW': 'zhHant' }[app];
  if (!field) throw new Error(`未知截图语言：${app}`);
  const label = (key) => {
    const entry = curated[key] ?? (generated[key]?.reviewed && generated[key]);
    const text = entry?.[field] ?? (entry && field === 'zhCN' ? key : undefined);
    if (!text) throw new Error(`缺少同意页文案：${app} ${key}`);
    return text;
  };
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
