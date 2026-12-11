import { describe, expect, it } from 'vitest';

import { COMMAND_INSTRUCTION_MAX_LENGTH, COMMAND_TEXT_MAX_LENGTH } from '@pressay/contracts';

import {
  commandInstruction,
  commandRejectionKey,
  commandTransportKey,
  instructionWithinLimit,
  parseCommandResult,
  selectionWithinLimit,
} from '../../harmony/entry/src/main/ets/ime/CommandPolicy';

const reply = (fields: Record<string, unknown>) =>
  JSON.stringify({
    requestId: 'req-1',
    text: '译文',
    wordCount: 2,
    delivery: 'replace',
    ...fields,
  });

describe('HarmonyOS command policy', () => {
  it('takes the stable transcript first, else the server final text, and never truncates', () => {
    expect(commandInstruction(' 翻译成英文 ', '翻译成英文。')).toBe('翻译成英文');
    expect(commandInstruction('  ', ' 缩成两句 ')).toBe('缩成两句');
    expect(commandInstruction('', ' ')).toBeNull();
  });

  it('checks the contract limits in UTF-16 code units, surrogate pairs included', () => {
    expect(instructionWithinLimit('a'.repeat(COMMAND_INSTRUCTION_MAX_LENGTH))).toBe(true);
    expect(instructionWithinLimit('a'.repeat(COMMAND_INSTRUCTION_MAX_LENGTH + 1))).toBe(false);
    expect(instructionWithinLimit('😀'.repeat(COMMAND_INSTRUCTION_MAX_LENGTH / 2))).toBe(true);
    expect(instructionWithinLimit(`${'😀'.repeat(COMMAND_INSTRUCTION_MAX_LENGTH / 2)}a`)).toBe(
      false,
    );
    expect(selectionWithinLimit('a'.repeat(COMMAND_TEXT_MAX_LENGTH))).toBe(true);
    expect(selectionWithinLimit(`${'😀'.repeat(COMMAND_TEXT_MAX_LENGTH / 2)}a`)).toBe(false);
  });

  it('rejects malformed replies by the shared schema rules', () => {
    expect(parseCommandResult(reply({}), 'req-1', '原文')).toEqual({
      text: '译文',
      delivery: 'replace',
      wordCount: 2,
    });
    expect(parseCommandResult(reply({ delivery: 'insert', wordCount: 0 }), 'req-1', '')).toEqual({
      text: '译文',
      delivery: 'insert',
      wordCount: 0,
    });
    const rejected = [
      reply({ requestId: undefined }),
      reply({ requestId: 'other' }),
      reply({ wordCount: undefined }),
      reply({ wordCount: '2' }),
      reply({ wordCount: -1 }),
      reply({ wordCount: 1.5 }),
      reply({ text: 7 }),
      reply({ text: '  ' }),
      reply({ delivery: undefined }),
      reply({ delivery: 'append' }),
      'not json',
    ];
    for (const body of rejected) expect(parseCommandResult(body, 'req-1', '原文')).toBeNull();
    // No selection only allows insert.
    expect(parseCommandResult(reply({}), 'req-1', '')).toBeNull();
  });

  it('maps rejections through the contract action table', () => {
    expect(commandRejectionKey(401, '')).toBe('sessionExpired');
    expect(commandRejectionKey(403, '{"code":"forbidden"}')).toBe('commandGiveUp');
    expect(commandRejectionKey(422, '{"code":"command_instruction_unclear"}')).toBe(
      'commandFixInput',
    );
    expect(commandRejectionKey(429, '{"code":"quota_exhausted"}')).toBe('quotaExhausted');
    expect(commandRejectionKey(503, '{"code":"upstream_unavailable"}')).toBe('commandRetryLater');
    expect(commandRejectionKey(426, '{"code":"client_unsupported"}')).toBe('commandUpdateClient');
    expect(commandRejectionKey(500, 'not json')).toBe('commandReportDefect');
  });

  it('separates an offline device from a service that did not answer', () => {
    expect(commandTransportKey({ code: 2300006 })).toBe('networkUnavailable');
    expect(commandTransportKey({ code: 2300028 })).toBe('commandRetryLater');
    expect(commandTransportKey(new Error('reset'))).toBe('commandRetryLater');
  });
});
