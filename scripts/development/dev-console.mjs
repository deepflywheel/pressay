import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { wrapAnsi } from 'fast-wrap-ansi';
import { turboCacheDirectory } from '../toolchain/scripts/turbo.mjs';

const apps = ['Desktop', 'Server', 'Web', 'Admin'];
const views = [...apps, 'All', 'Errors', 'Build'];
// Match the entire Chromium diagnostic so a second error on the same line stays visible.
const macDaemonWarning =
  /^\[\d+:\d{4}\/\d{6}\.\d{6}:ERROR:sandbox\/mac\/system_services\.cc:35\] SetApplicationIsDaemon: Error Domain=NSOSStatusErrorDomain Code=-50 "paramErr: error in user parameter list" \(-50\)$/;
const colors = [36, 35, 32, 33, 37, 31, 90];
const paint = (color, text) => `\x1b[${color}m${text}\x1b[0m`;
const wrap = (text, width) =>
  wrapAnsi(text, width, { hard: true, trim: false, wordWrap: false }).split('\n');

export function parseLine(raw) {
  const line = stripVTControlCharacters(raw)
    .replaceAll('\t', '  ')
    .replace(/\p{Cc}/gu, '')
    .trimEnd();
  const match = /^(@pressay\/[\w.-]+|\/\/):([\w:-]+):(?: |$)(.*)$/.exec(line);
  const app =
    match?.[2] === 'dev' && apps.find((name) => match[1] === '@pressay/' + name.toLowerCase());
  const source = app || 'Build';
  const text = app ? match[3] : line;
  if (!text.trim()) return;
  const warning = source === 'Desktop' && macDaemonWarning.test(text);
  const error =
    !warning &&
    /\b(?:fatal|panic|uncaught|unhandledrejection|[a-z]*error|elifecycle|eaddrinuse)\b|\bfailed to\b|exited \([1-9]\d*\)|"level"\s*:\s*(?:50|60)\b/i.test(
      text,
    ) &&
    !/\b(?:no|0) errors?\b/i.test(text);
  return {
    source,
    text: text.slice(0, 4096) + (text.length > 4096 ? ' ... [truncated]' : ''),
    error,
    warning,
  };
}

export class ConsoleModel {
  logs = new Map(views.map((view) => [view, []]));
  selected = 0;
  query = '';
  editing = false;
  offset = 0;
  page = 1;
  paused = null;

  add(raw) {
    const entry = parseLine(raw);
    if (!entry) return;
    for (const view of [entry.source, 'All', ...(entry.error ? ['Errors'] : [])]) {
      const log = this.logs.get(view);
      log.push(entry);
      if (log.length > 1500) log.shift();
    }
  }

  matches(entry) {
    return !this.query || entry.text.toLowerCase().includes(this.query.toLowerCase());
  }

  key(value, key) {
    if (key.name === 'escape') {
      this.editing = false;
      this.query = '';
    } else if (this.editing) {
      if (key.name === 'return') this.editing = false;
      else if (key.name === 'backspace') this.query = [...this.query].slice(0, -1).join('');
      else if (value && !key.ctrl && !key.meta && !/\p{Cc}/u.test(value))
        this.query = (this.query + value).slice(0, 80);
    } else if (value === '/') this.editing = true;
    else if (key.name === 'pageup' || key.name === 'pagedown') {
      this.offset = Math.max(0, this.offset + (key.name === 'pageup' ? this.page : -this.page));
      this.paused = this.offset ? (this.paused ?? [...this.logs.get(views[this.selected])]) : null;
      return;
    } else if (['left', 'up'].includes(key.name))
      this.selected = (this.selected + views.length - 1) % views.length;
    else if (['right', 'down', 'tab'].includes(key.name))
      this.selected = (this.selected + 1) % views.length;
    else if (/^[1-7]$/.test(value)) this.selected = Number(value) - 1;
    else if (value === 's') this.selected = 4;
    else if (value === 'e') this.selected = 5;
    else if (value === 'b') this.selected = 6;
    else if (key.name !== 'end') return;
    this.offset = 0;
    this.paused = null;
  }

  frame(columns, rows) {
    const width = Math.max(1, columns - 1);
    if (width < 30 || rows < 4) return 'Enlarge terminal to view logs'.slice(0, width);
    const wide = width >= 76 && rows >= 10;
    const view = views[this.selected];
    const count = this.logs.get('Errors').length;
    const pane = width - (wide ? 18 : 0);
    const height = rows - 2;
    const title = () =>
      (width >= 52 ? 'Pressay Dev   ' : '') +
      (this.selected + 1) +
      ' ' +
      view +
      '   Errors ' +
      count +
      (this.paused ? '   PAUSED' : '');
    const log = this.paused ?? this.logs.get(view);
    const body = [];
    this.page = height - 1;
    for (let i = log.length - 1; i >= 0 && body.length < height + this.offset; i--) {
      if (!this.matches(log[i])) continue;
      const { source, text, error, warning } = log[i];
      const label = view === 'All' || view === 'Errors' ? '[' + source + '] ' : '';
      const color = error
        ? '1;31'
        : warning
          ? '1;33'
          : label
            ? colors[views.indexOf(source)]
            : null;
      for (const part of wrap(label + (warning ? '[Warning] ' : '') + text, pane).reverse()) {
        body.push(color ? paint(color, part) : part);
      }
    }
    this.offset = Math.min(this.offset, Math.max(0, body.length - height));
    if (!this.offset) this.paused = null;
    if (!body.length)
      body.push(
        paint(
          90,
          this.query
            ? 'No matching lines'
            : view === 'Errors'
              ? 'No errors detected'
              : 'Waiting for output...',
        ),
      );
    const lines = [paint(count ? '1;31' : '1;36', title().slice(0, width))];
    const visible = body.slice(this.offset, this.offset + height).reverse();
    for (let i = 0; i < height; i++) {
      const name = views[i];
      const errors = apps.includes(name)
        ? this.logs.get(name).filter((entry) => entry.error).length
        : 0;
      const badge = errors
        ? '!' + Math.min(errors, 999)
        : name === 'Errors'
          ? String(count)
          : apps.includes(name) && this.logs.get(name).length
            ? '*'
            : '';
      const item = name ? ` ${i + 1} ${name.padEnd(8)}${badge.padStart(4)} ` : ' '.repeat(16);
      const side =
        paint(i === this.selected ? '7;1' : errors ? '1;31' : (colors[i] ?? 90), item) + '│ ';
      lines.push((wide ? side : '') + (visible[i] ?? ''));
    }
    const help =
      this.editing || this.query
        ? '/' + this.query + (this.editing ? '_' : '') + '   Esc clear'
        : wide
          ? '1-7 / arrows switch   / search   PgUp/PgDn scroll   End live   Ctrl+C stop'
          : '←→ switch   / find   ^C stop';
    lines.push(paint(90, wrap(help, width)[0]));
    return lines.join('\r\n');
  }
}

// Disable stale mouse tracking before restoring echo. Never request mouse events.
const mouseOff = '\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1015l\x1b[?1006l';

export function runConsole(command, args) {
  const { stdin, stdout } = process;
  const interactive = stdin.isTTY && stdout.isTTY && process.env.TERM !== 'dumb';
  const child = spawn(command, args, {
    stdio: interactive ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: { ...process.env, TURBO_CACHE_DIR: turboCacheDirectory() },
  });
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    restore();
    child.kill('SIGTERM');
  }
  const model = new ConsoleModel();
  let pending;
  let active = false;
  function draw() {
    pending = undefined;
    if (active) stdout.write('\x1b[H\x1b[2J' + model.frame(stdout.columns, stdout.rows));
  }
  function refresh() {
    if (active && !pending) pending = setTimeout(draw, 50);
  }
  function input(value, key) {
    if (key.ctrl && key.name === 'c') return stop();
    model.key(value, key);
    refresh();
  }
  function restore() {
    if (!active) return;
    active = false;
    clearTimeout(pending);
    stdout.off('resize', refresh);
    stdin.off('keypress', input);
    stdout.write(mouseOff);
    stdin.setRawMode(false);
    stdin.pause();
    stdout.write('\x1b[0m\x1b[?1049l\x1b[?25h');
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
  // pnpm may start a separate process group beyond the matrix owner's reach.
  const owner = Number(process.env.DF_DEV_SESSION_PID);
  if (Number.isSafeInteger(owner) && owner > 0) {
    const monitor = setInterval(() => {
      try {
        process.kill(owner, 0);
      } catch (error) {
        if (error.code === 'ESRCH') stop();
      }
    }, 500);
    monitor.unref();
    child.once('close', () => clearInterval(monitor));
  }
  process.once('exit', restore);
  child.on('error', (error) => {
    restore();
    console.error(error);
    process.exitCode = 1;
  });
  child.once('close', (code, signal) => {
    restore();
    process.exitCode = stopping ? 0 : (code ?? 1);
    if (interactive && !stopping && (code || signal)) {
      for (const { source, text } of model.logs.get('All').slice(-20))
        console.error('[' + source + '] ' + text);
    }
  });
  if (!interactive) return;
  stdin.setRawMode(true);
  active = true;
  stdout.write(mouseOff + '\x1b[?1049h\x1b[?25l');
  emitKeypressEvents(stdin);
  stdin.on('keypress', input);
  stdout.on('resize', refresh);
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream, terminal: false }).on('line', (line) => {
      model.add(line);
      refresh();
    });
  }
  draw();
}

if (import.meta.main) {
  const require = createRequire(import.meta.url);
  runConsole(process.execPath, [require.resolve('turbo/bin/turbo'), ...process.argv.slice(2)]);
}
