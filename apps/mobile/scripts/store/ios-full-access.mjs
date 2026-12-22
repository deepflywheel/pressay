/** Settings exposes the alert before it accepts touches. Re-read it on every poll and
 * retry a missed tap only if the same Pressay prompt is still present. */
export async function confirmPressayFullAccess(read, tap, pause) {
  let taps = 0;
  let pending = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const nodes = read();
    pending = nodes.some(
      (node) =>
        node.type === 'StaticText' &&
        /^Allow Full Access for [“"]Pressay[”"] Keyboards?\?$/u.test(node.AXLabel),
    );
    const allow = nodes.find(
      (node) => node.type === 'Button' && node.AXLabel === 'Allow' && node.enabled,
    );
    if (pending && allow && taps < 2) {
      tap(allow);
      taps += 1;
    } else if (
      taps &&
      !pending &&
      !allow &&
      nodes.some((node) => node.AXLabel === 'Allow Full Access' && String(node.AXValue) === '1')
    ) {
      return;
    }
    await pause(700);
  }
  if (!taps) throw new Error('找不到 Pressay 键盘的完全访问确认按钮');
  if (pending) throw new Error('Pressay 键盘的完全访问确认弹窗未关闭');
  throw new Error('确认后未检测到 Pressay 键盘的完全访问开关已开启');
}
