import curated from '../../src/ui/curated-localizations.json' with { type: 'json' };
import generated from '../../src/ui/generated-localizations.json' with { type: 'json' };

/** Use the same reviewed strings as the app for screenshot automation. */
export function storeLabel(app, key) {
  const field = { 'en-US': 'en', 'zh-CN': 'zhCN', 'zh-TW': 'zhHant' }[app];
  if (!field) throw new Error(`未知截图语言：${app}`);
  const entry = curated[key] ?? (generated[key]?.reviewed && generated[key]);
  const text = entry?.[field] ?? (entry && field === 'zhCN' ? key : undefined);
  if (!text) throw new Error(`缺少截图文案：${app} ${key}`);
  return text;
}
