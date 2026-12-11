import { describe, expect, it } from 'vitest';

import { commandInstructionOf, keyboardRunReportedPhase } from './command-run';

describe('commandInstructionOf', () => {
  it('prefers the client transcript over a differing server final text', () => {
    expect(commandInstructionOf({ transcript: ' 翻译成英文 ', refinedText: '翻译成英文。' })).toBe(
      '翻译成英文',
    );
  });

  it('falls back to the server final text when the client transcript is missing or blank', () => {
    expect(commandInstructionOf({ refinedText: ' 缩成两句 ' })).toBe('缩成两句');
    expect(commandInstructionOf({ transcript: '  ', refinedText: '缩成两句' })).toBe('缩成两句');
  });

  it('returns an empty instruction when nothing was heard', () => {
    expect(commandInstructionOf({ transcript: '', refinedText: ' ' })).toBe('');
  });
});

describe('keyboardRunReportedPhase', () => {
  it('keeps a command run in refining until the writing result settles it', () => {
    expect(keyboardRunReportedPhase('command', 'succeeded')).toBe('refining');
    expect(keyboardRunReportedPhase('command', 'failed')).toBe('failed');
    expect(keyboardRunReportedPhase('command', 'sustained')).toBe('sustained');
  });

  it('reports dictation and translation phases unchanged', () => {
    expect(keyboardRunReportedPhase('dictation', 'succeeded')).toBe('succeeded');
    expect(keyboardRunReportedPhase('translation', 'succeeded')).toBe('succeeded');
  });
});
