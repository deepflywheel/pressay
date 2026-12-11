/**
 * iPhone host driver for the scripted acceptance runner.
 *
 * Taps and reads go through the on-device XCUITest driver (see driver.mjs). Speech is a WAV file
 * copied into the Debug app's container, which the build substitutes for microphone samples: real
 * audio session, real recognition, real backend, no loudspeaker.
 *
 * Driver queries must stay narrow: a broad predicate makes XCUITest re-snapshot every element and
 * the runner times out.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { sleep } from '../mobile/cases.mjs';

export const NOTES = 'com.apple.mobilenotes';

const START = '点击说话';
const STOP = '再次点击以完成';
const CANCEL = '取消录音';
const COMMAND = '帮我写';

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

export function createIosHost(options) {
  const { device, bundle, port, workDir, voice } = options;
  const corpus = path.join(workDir, 'corpus');
  mkdirSync(corpus, { recursive: true });

  const raw = (command) =>
    new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      let buffer = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('driver timed out'));
      }, 60_000);
      socket.on('connect', () => socket.write(`${JSON.stringify(command)}\n`));
      socket.on('data', (chunk) => {
        buffer += chunk;
        if (!buffer.includes('\n')) return;
        clearTimeout(timer);
        socket.end();
        resolve(JSON.parse(buffer.trim()));
      });
      socket.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

  const host = {
    options,
    labels: { START, STOP, CANCEL, COMMAND },

    /**
     * Sends one command to the device driver. The driver's test runner restarts itself when a
     * query times out, so a failed command waits for it to answer again and is sent once more.
     */
    async op(command) {
      try {
        return await raw(command);
      } catch (first) {
        const deadline = Date.now() + 120_000;
        while (Date.now() < deadline) {
          await sleep(5000);
          if (await host.ready()) return raw(command);
        }
        throw new Error(
          `iPhone driver unreachable on port ${port} (${first.message}); start it with driver.mjs serve and unlock the phone`,
        );
      }
    },

    async ready() {
      try {
        return (await raw({ op: 'ping' })).ok === true;
      } catch {
        return false;
      }
    },

    async screenshot() {
      const reply = await host.op({ op: 'shot' });
      return reply.png ? Buffer.from(reply.png, 'base64') : null;
    },

    // --- speech ------------------------------------------------------------------------------

    speech: {
      render(text) {
        const name = createHash('sha256').update(`${voice}|${text}`).digest('hex').slice(0, 16);
        const file = path.join(corpus, `${name}.wav`);
        if (!existsSync(file)) {
          run('say', ['-v', voice, '-o', file, '--data-format=LEI16@16000', text]);
        }
        const seconds = Number(
          /estimated duration: ([\d.]+)/u.exec(run('afinfo', [file]))?.[1] ?? 0,
        );
        return { file, seconds };
      },
      silence(seconds) {
        const file = path.join(corpus, `silence-${seconds}.wav`);
        if (!existsSync(file)) {
          const bytes = Math.round(seconds * 16_000) * 2;
          const header = Buffer.alloc(44);
          header.write('RIFF', 0);
          header.writeUInt32LE(36 + bytes, 4);
          header.write('WAVEfmt ', 8);
          header.writeUInt32LE(16, 16);
          header.writeUInt16LE(1, 20);
          header.writeUInt16LE(1, 22);
          header.writeUInt32LE(16_000, 24);
          header.writeUInt32LE(32_000, 28);
          header.writeUInt16LE(2, 32);
          header.writeUInt16LE(16, 34);
          header.write('data', 36);
          header.writeUInt32LE(bytes, 40);
          writeFileSync(file, Buffer.concat([header, Buffer.alloc(bytes)]));
        }
        return { file, seconds };
      },
      /** Makes `file` what the app captures from the next recording on. */
      load(file) {
        run('xcrun', [
          'devicectl',
          'device',
          'copy',
          'to',
          '--device',
          device,
          '--domain-type',
          'appDataContainer',
          '--domain-identifier',
          bundle,
          '--source',
          file,
          '--destination',
          'Documents/acceptance-microphone.wav',
        ]);
      },
    },

    // --- keyboard, and Notes as the target ---------------------------------------------------------------------

    keyboard: {
      /** Labels of the buttons on screen, the Pressay keyboard's among them. */
      async labels() {
        return (await host.op({ op: 'labels', app: NOTES, max: 120 })).labels ?? [];
      },
      /** Taps the button whose label holds `label` (a mode prefix may precede the name). */
      async tap(label) {
        const full = (await host.keyboard.labels()).find((item) => item.includes(label)) ?? label;
        return host.op({ op: 'tap', app: NOTES, label: full, timeout: 4 });
      },
      /** True when a button whose label holds `label` is on screen. */
      async has(label) {
        if ((await host.keyboard.labels()).some((item) => item.includes(label))) return true;
        return (await host.op({ op: 'exists', app: NOTES, label, timeout: 2 })).exists === true;
      },
    },

    target: {
      text: async () => (await host.op({ op: 'text', app: NOTES })).value ?? '',
      /** Opens a new note through the home screen, so the keyboard gets the host identity. */
      async open() {
        await host.op({ op: 'home' });
        await sleep(1200);
        await host.op({ op: 'activate', app: NOTES });
        await sleep(2500);
        // Notes reopens on whatever was showing last; leave an open note before creating one.
        let created = { ok: false };
        for (let attempt = 0; attempt < 3 && !created.ok; attempt += 1) {
          const buttons = await host.keyboard.labels();
          if (buttons.includes('新备忘录')) {
            created = await host.op({ op: 'tap', app: NOTES, label: '新备忘录', timeout: 4 });
          } else {
            const exit = buttons.includes('完成') ? '完成' : '返回';
            await host.op({ op: 'tap', app: NOTES, label: exit, timeout: 3 });
            await sleep(1500);
          }
        }
        if (!created.ok) throw new Error('Notes: cannot find the new note button');
        await sleep(2000);
        await host.target.voiceSurface();
      },
      /** Waits for the Pressay voice surface, cycling the system keyboard switcher when needed. */
      async voiceSurface() {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          if (await host.keyboard.has(START)) {
            // A freshly mounted keyboard may drop a tap during its first seconds.
            await sleep(2000);
            return;
          }
          await host.op({ op: 'tapxy', app: NOTES, x: 0.09, y: 0.957 });
          await sleep(1800);
        }
        throw new Error('Notes: the Pressay voice keyboard did not appear');
      },
      async type(value) {
        await host.op({ op: 'type', app: NOTES, value });
        await sleep(600);
      },
    },

    // --- Pressay app -----------------------------------------------------------------------------

    app: {
      /** Texts of the newest history entries, newest first (time prefix removed). */
      async history(limit = 3) {
        await host.op({ op: 'activate', app: bundle });
        await sleep(2500);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await host.op({ op: 'tap', app: bundle, label: '历史记录', timeout: 4 });
          await sleep(2500);
          // A plain predicate: a regular expression here makes the query slow enough to time out.
          const reply = await host.op({
            op: 'find',
            app: bundle,
            predicate: 'elementType == 9 AND label CONTAINS ", "',
            max: limit + 4,
          });
          const rows = (reply.els ?? [])
            .map((row) => row.l)
            .filter((label) => /^\d{1,2}:\d{2}, /u.test(label))
            .map((label) => label.replace(/^\d{1,2}:\d{2}, /u, ''))
            .slice(0, limit);
          if (rows.length > 0) return rows;
        }
        return [];
      },
    },
  };
  return host;
}
