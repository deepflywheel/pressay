/**
 * Parts of the desktop host drivers that do not depend on the operating system: the renderer
 * bridge over the Chromium debugging port, the diagnostic log reader, and WAV helpers.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Renderer access over the debugging port of a candidate started with it. */
export function createBridge(debugPort) {
  /** Debuggable renderers; empty while the candidate is still starting. */
  const pages = async () => {
    try {
      return await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    } catch {
      return [];
    }
  };

  /** Evaluates an expression in a renderer that has the desktop bridge and returns its JSON value. */
  async function bridge(expression, page = 'hub.html') {
    const list = await pages();
    const target = list.find((item) => item.url.includes(page)) ?? list[0];
    if (!target)
      throw new Error('no debuggable renderer; is the candidate running with the debug port?');
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    try {
      const reply = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('renderer evaluation timed out')), 20_000);
        socket.addEventListener('message', (event) => {
          const message = JSON.parse(event.data);
          if (message.id !== 1) return;
          clearTimeout(timer);
          resolve(message);
        });
        socket.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: {
              expression: `(async () => JSON.stringify(await (${expression})))()`,
              awaitPromise: true,
              returnByValue: true,
            },
          }),
        );
      });
      if (reply.result?.exceptionDetails) {
        throw new Error(
          reply.result.exceptionDetails.exception?.description ?? 'renderer evaluation failed',
        );
      }
      const value = reply.result?.result?.value;
      return value === undefined ? undefined : JSON.parse(value);
    } finally {
      socket.close();
    }
  }

  return { pages, bridge };
}

/** Reader for the desktop diagnostic log; `mark()` then `since(mark)` brackets one action. */
export function createLog(devlog) {
  return {
    mark: () => (existsSync(devlog) ? readFileSync(devlog, 'utf8').split('\n').length - 1 : 0),
    since(mark) {
      if (!existsSync(devlog)) return [];
      return readFileSync(devlog, 'utf8')
        .split('\n')
        .slice(mark)
        .filter(Boolean)
        .flatMap((line) => {
          try {
            const entry = JSON.parse(line);
            const attributes = { ...entry.attributes };
            delete attributes['pressay.app'];
            return [{ time: entry.time, name: entry['event.name'] ?? '', attributes }];
          } catch {
            return [];
          }
        });
    },
  };
}

/** Writes `seconds` of 48 kHz mono 16-bit silence. */
export function writeSilence(file, seconds) {
  const samples = Math.round(seconds * 48_000);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples * 2, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(48_000, 24);
  header.writeUInt32LE(96_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples * 2, 40);
  writeFileSync(file, Buffer.concat([header, Buffer.alloc(samples * 2)]));
}

/** Duration of a PCM WAV file, from its byte rate and data chunk. */
export function wavSeconds(file) {
  const bytes = readFileSync(file);
  const byteRate = bytes.readUInt32LE(28);
  const data = bytes.indexOf('data', 12, 'latin1');
  const length =
    data < 0 ? bytes.length - 44 : Math.min(bytes.readUInt32LE(data + 4), bytes.length - data - 8);
  return length / byteRate;
}

/**
 * Reads and operates the candidate's own windows through the debugging port: the page is the
 * window's HTML file name (hub.html, onboarding.html, login.html, capsule.html, alert.html,
 * translation.html). Elements are found the way a person finds them, by visible text or
 * accessible name; a CSS selector is the fallback for elements without either.
 */
export function createUi(bridge, pages) {
  const FIND = `
    const visible = (element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const nameOf = (element) =>
      (element.getAttribute('aria-label') || element.innerText || element.value || element.getAttribute('placeholder') || '').trim();
    const find = (target) => {
      if (target.selector) return [...document.querySelectorAll(target.selector)].filter(visible)[target.index ?? 0] ?? null;
      const pool = [...document.querySelectorAll(target.within ? target.within + ' *' : 'button, a, [role], input, textarea, select, label, summary, [tabindex]')].filter(visible);
      const exact = pool.filter((element) => nameOf(element) === target.text);
      const loose = exact.length > 0 ? exact : pool.filter((element) => nameOf(element).includes(target.text));
      // The innermost match is the control itself, not a container that inherits its text.
      const inner = loose.filter((element) => !loose.some((other) => other !== element && element.contains(other)));
      return inner[target.index ?? 0] ?? null;
    };
  `;
  const target = (value) => JSON.stringify(typeof value === 'string' ? { text: value } : value);
  const ui = {
    /** File names of the candidate's open windows. */
    async windows() {
      return (await pages())
        .filter((item) => item.type === 'page')
        .map((item) => new URL(item.url).pathname.split('/').pop());
    },
    isOpen: async (page) => (await ui.windows()).includes(page),
    text: (page) => bridge('document.body.innerText', page),
    /** Current hub route or any other location detail, as evidence. */
    location: (page) => bridge('location.hash || location.pathname', page),
    exists: (page, what) =>
      bridge(`(() => { ${FIND} return find(${target(what)}) !== null; })()`, page),
    /** `{ disabled, text, value, checked }` of an element, or null. */
    state: (page, what) =>
      bridge(
        `(() => { ${FIND} const element = find(${target(what)}); if (!element) return null;
          return { disabled: element.disabled === true || element.getAttribute('aria-disabled') === 'true', text: nameOf(element), value: element.value ?? null, checked: element.checked ?? element.getAttribute('aria-checked') ?? element.getAttribute('aria-selected') ?? null }; })()`,
        page,
      ),
    /**
     * Centre of an element in screen points (window origin plus the element's box), for hosts that
     * click with the real pointer; null when the element is absent.
     */
    screenPoint: (page, what) =>
      bridge(
        `(() => { ${FIND} const element = find(${target(what)}); if (!element) return null;
          const box = element.getBoundingClientRect();
          return { x: window.screenX + box.x + box.width / 2, y: window.screenY + box.y + box.height / 2 }; })()`,
        page,
      ),
    /** Clicks with real pointer events so press handlers that ignore `click()` still fire. */
    async click(page, what) {
      const clicked = await bridge(
        `(() => { ${FIND} const element = find(${target(what)}); if (!element) return false;
          element.scrollIntoView({ block: 'center' });
          const box = element.getBoundingClientRect();
          const init = { bubbles: true, cancelable: true, composed: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true };
          element.dispatchEvent(new PointerEvent('pointerdown', init));
          element.dispatchEvent(new MouseEvent('mousedown', init));
          element.focus?.();
          element.dispatchEvent(new PointerEvent('pointerup', init));
          element.dispatchEvent(new MouseEvent('mouseup', init));
          element.dispatchEvent(new MouseEvent('click', init));
          return true; })()`,
        page,
      );
      if (!clicked) throw new Error(`${page}: nothing to click for ${target(what)}`);
      await sleep(400);
    },
    /** Replaces the value of an input the way typing does, so controlled inputs see the change. */
    async fill(page, what, value) {
      const filled = await bridge(
        `(() => { ${FIND} const element = find(${target(what)}); if (!element) return false;
          element.focus();
          const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, ${JSON.stringify(value)});
          element.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${JSON.stringify(value)}, inputType: 'insertText' }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
          return true; })()`,
        page,
      );
      if (!filled) throw new Error(`${page}: no input for ${target(what)}`);
      await sleep(200);
    },
    /** Sends a key to the focused element of a window (Enter, Escape, …). */
    press: (page, key) =>
      bridge(
        `(() => { const element = document.activeElement ?? document.body;
          for (const type of ['keydown', 'keyup']) element.dispatchEvent(new KeyboardEvent(type, { key: ${JSON.stringify(key)}, code: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));
          return true; })()`,
        page,
      ),
    /** Waits until `probe()` is truthy; returns its value, or null after `seconds`. */
    async wait(probe, seconds = 10, interval = 300) {
      const deadline = Date.now() + seconds * 1000;
      for (;;) {
        const value = await Promise.resolve()
          .then(probe)
          .catch(() => null);
        if (value) return value;
        if (Date.now() >= deadline) return null;
        await sleep(interval);
      }
    },
    waitText: (page, text, seconds = 10) =>
      ui.wait(async () => (await ui.text(page)).includes(text), seconds),
    waitWindow: (page, seconds = 15) => ui.wait(() => ui.isOpen(page), seconds),
  };
  return ui;
}
