/** Android may expose the inline details link in the disclosure text or as a separate node. */
export function hasConsentLabel(node, label) {
  return node.bottom > node.top && [node.text, node.desc].some((value) => value?.includes(label));
}

/** Only the space between the three promises and the disclosure can hold the privacy card. */
export function playConsentBand(nodes, labels) {
  const locate = (label) => nodes.find((node) => hasConsentLabel(node, label));
  const disclosure = locate(labels.disclosure);
  const details = locate(labels.details);
  const action = locate(labels.action);
  if (!disclosure || !details || !action || action.top < disclosure.bottom) return null;
  const promises = labels.promises.map(locate);
  if (promises.some((node) => !node)) return null;
  const top = Math.max(...promises.map((node) => node.bottom)) + 48;
  const bottom = Math.min(disclosure.top, details.top) - 48;
  return top < bottom ? { top, bottom } : null;
}
