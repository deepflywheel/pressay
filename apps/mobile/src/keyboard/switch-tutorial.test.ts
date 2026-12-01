import { describe, expect, it } from 'vitest';
import { IDLE_VOICE, parseKeyboardModel } from './model';
import {
  SWITCH_TUTORIAL_PAGES,
  isLastTutorialPage,
  turnTutorialPage,
  wantsSwitchTutorial,
} from './switch-tutorial';

const VOICE = { id: 'voice', kind: 'voice', glyph: '' } as const;
const ENGLISH = { id: 'ime:en-US:qwerty', kind: 'ime', glyph: 'EN' } as const;
const READY = {
  switchTutorial: true,
  secureInput: false,
  coach: null,
  keyboards: [VOICE, ENGLISH],
  voice: IDLE_VOICE,
} as const;

describe('切换教学的触发判据', () => {
  it('原生给出标记且四项表面条件都成立才画', () => {
    expect(wantsSwitchTutorial(READY)).toBe(true);
  });

  it('任一条件不成立即不画：没有标记、安全输入、run 进行中、引导教学在场、可切换的面不足两个', () => {
    expect(wantsSwitchTutorial({ ...READY, switchTutorial: false })).toBe(false);
    expect(wantsSwitchTutorial({ ...READY, secureInput: true })).toBe(false);
    expect(wantsSwitchTutorial({ ...READY, voice: { ...IDLE_VOICE, runActive: true } })).toBe(
      false,
    );
    expect(wantsSwitchTutorial({ ...READY, coach: 'dictation' })).toBe(false);
    expect(wantsSwitchTutorial({ ...READY, coach: 'command' })).toBe(false);
    expect(wantsSwitchTutorial({ ...READY, keyboards: [ENGLISH] })).toBe(false);
    expect(wantsSwitchTutorial({ ...READY, keyboards: [] })).toBe(false);
  });

  it('模型缺字段或取值读不懂时按不出处理（Android 与旧原生恒不带标记）', () => {
    expect(parseKeyboardModel({}).switchTutorial).toBe(false);
    expect(parseKeyboardModel({ switchTutorial: 'yes' }).switchTutorial).toBe(false);
    expect(parseKeyboardModel({ switchTutorial: true }).switchTutorial).toBe(true);
  });
});

describe('切换教学的翻页', () => {
  it('恰好两页：先滑动切换，再语音键', () => {
    expect(SWITCH_TUTORIAL_PAGES).toEqual(['swipe', 'voice']);
  });

  it('翻页不循环：两端继续翻停在原页', () => {
    expect(turnTutorialPage(0, 1)).toBe(1);
    expect(turnTutorialPage(1, 1)).toBe(1);
    expect(turnTutorialPage(1, -1)).toBe(0);
    expect(turnTutorialPage(0, -1)).toBe(0);
  });

  it('只有末页的按钮是「知道了」', () => {
    expect(isLastTutorialPage(0)).toBe(false);
    expect(isLastTutorialPage(1)).toBe(true);
  });
});
