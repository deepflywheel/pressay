import { describe, expect, it, vi } from 'vitest';
import {
  speechStopRoute,
  speechStreamLossAction,
  speechStreamLossLeavesGap,
} from '@pressay/contracts';
import decisions from '../src/fixtures/run-decisions.json';
import { VoiceRunLifetime } from '../src/voice-run-lifetime.js';

describe('语音录制与交付的跨端场景', () => {
  it.each(decisions.loss)(
    '断流时已停录 $stopped，文件能力 $canRecoverFile，已发送 $submittedBytes 字节，执行 $action 且停录后走 $stopRoute',
    (input) => {
      const action = speechStreamLossAction(input);
      const knownAudioGap = speechStreamLossLeavesGap(input);
      expect(action).toBe(input.action);
      expect(knownAudioGap).toBe(input.gap);
      expect(
        speechStopRoute({
          fileRecoveryRequired: action === 'recover_file',
          knownAudioGap,
          canRecoverFile: input.canRecoverFile,
        }),
      ).toBe(input.stopRoute);
    },
  );
  it.each(decisions.delivery)(
    '按 $events 顺序收到语音回调，仅 $winner 可交付且只清理一次',
    ({ events, winner }) => {
      const lifetime = new VoiceRunLifetime();
      expect(lifetime.resultPending).toBe(true);
      const cleanup = vi.fn();
      const state = { runId: 'run', confirmed: false };
      const delivered: string[] = [];
      for (const event of events) {
        if (event === 'confirm') state.confirmed = true;
        else if (event === 'cancel') lifetime.release(cleanup);
        else if (lifetime.claim(state, state.runId) === 'accepted') delivered.push(event);
      }
      expect(lifetime.resultPending).toBe(false);
      lifetime.release(cleanup);
      lifetime.release(cleanup);
      expect(delivered).toEqual(winner === null ? [] : [winner]);
      expect(cleanup).toHaveBeenCalledOnce();
    },
  );
  it('确认前收到终稿或确认后收到旧任务的终稿，不占用当前任务的交付机会', () => {
    const lifetime = new VoiceRunLifetime();
    const state = { runId: 'new', confirmed: false };
    expect(lifetime.claim(state, 'new')).toBe('inactive');
    state.confirmed = true;
    expect(lifetime.claim(state, 'old')).toBe('inactive');
    expect(lifetime.claim(state, 'new')).toBe('accepted');
    expect(lifetime.claim(state, 'new')).toBe('duplicate');
  });
});
