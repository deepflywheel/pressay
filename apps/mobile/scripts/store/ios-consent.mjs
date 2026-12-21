import { consentLabels } from './consent-labels.mjs';

/** Locate each commitment above the real disclosure and its inline details link. */
export function iosConsentBand(elements, app) {
  const labels = consentLabels(app);
  const find = (type, label) =>
    elements.find(
      (element) =>
        element.type === type &&
        element.AXLabel === label &&
        element.frame.height > 0 &&
        element.frame.width > 0,
    )?.frame;
  const action = find('Button', labels.action);
  const details = find('Button', labels.details);
  const disclosure =
    find('StaticText', labels.disclosure + ' ' + labels.details) ??
    find('StaticText', labels.disclosure);
  if (!action || action.y <= 600 || action.width <= 300) throw new Error('同意页上找不到主按钮');
  if (
    !disclosure ||
    disclosure.width <= 300 ||
    disclosure.height >= 200 ||
    disclosure.y <= 400 ||
    disclosure.y + disclosure.height > action.y ||
    !details ||
    details.y < disclosure.y ||
    details.y + details.height > action.y
  ) {
    throw new Error('同意页上找不到数据发送说明或处理详情链接');
  }
  const promises = labels.promises.map((label) => find('StaticText', label));
  if (promises.some((frame) => !frame || frame.y < 0 || frame.y + frame.height > disclosure.y))
    throw new Error('同意页上三条隐私承诺没有全部出现');
  const top = Math.max(...promises.map((frame) => frame.y + frame.height)) + 16;
  const bottom = disclosure.y - 16;
  if (top >= bottom) throw new Error('同意页上没有可放置隐私横幅的留白');
  return { top, bottom };
}
