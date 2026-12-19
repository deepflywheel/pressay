import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';

import { Alert, Button, Card } from '@heroui/react';

import { OnboardingSplit } from '../shared/onboarding-shell.js';
import { bridge } from '../shared/bridge.js';
import { MicrophonePicker } from '../shared/microphone-picker.js';
import { Waveform } from '../shared/waveform.js';
import { useDesktopLocalization } from '../shared/i18n.js';

import { ActionRow, BackButton, StepDescription, StepTitle } from './layout.js';
import type { OnboardingStep } from './steps.js';

/**
 * Microphone self-check.
 *
 * Do only one thing: let users see the waveform moving with their speech.
 * "Permission granted, but device does not respond" is the most common silent failure in such products.
 * The authorization status is good, but nothing is recorded by the user. This is exposed on the prompt immediately.
 * It's much better than waiting until the first real conversation to realize it.
 */
export function MicrophoneCheck({
  step,
  onBack,
  onNext,
}: {
  step: OnboardingStep;
  onBack: () => void;
  onNext: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const resetCapture = useCallback(() => {
    setReady(false);
    setError(null);
    setHeard(false);
    setLevel(0);
  }, []);

  useEffect(() => {
    let disposed = false;

    const run = async (): Promise<void> => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        });
        if (disposed) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        const audioContext = new AudioContext();
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 1024;
        audioContext.createMediaStreamSource(stream).connect(analyser);

        const samples = new Float32Array(analyser.fftSize);
        let frame = 0;

        const tick = (): void => {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) sum += sample * sample;
          const level = Math.min(1, Math.pow(Math.sqrt(sum / samples.length) * 6, 0.7));
          if (level > 0.06) setHeard(true);

          setLevel(level);
          frame = requestAnimationFrame(tick);
        };
        tick();
        setReady(true);

        cleanupRef.current = () => {
          cancelAnimationFrame(frame);
          stream.getTracks().forEach((track) => track.stop());
          void audioContext.close();
        };
      } catch {
        if (!disposed) setError('onboarding.microphone_failed');
      }
    };

    void run();
    return () => {
      disposed = true;
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
    // Since changing the device requires rebuilding the entire audio capture link, the deviceId becomes dependent on other elements.
  }, [deviceId, attempt]);

  // When opening the selector, read the current settings once to ensure the selected state matches the actual device in use.
  useEffect(() => {
    void bridge()
      .settings.get()
      .then((settings) => {
        if (settings.device.microphoneDeviceId !== null) {
          resetCapture();
          setDeviceId(settings.device.microphoneDeviceId);
        }
      });
  }, [resetCapture]);

  return (
    <div className="onboarding-task">
      <OnboardingSplit
        shore
        visual={
          <Card className="mx-auto w-full max-w-[338px] gap-5 px-8 py-8">
            <p className="text-center text-base font-medium text-foreground">
              {t('onboarding.microphone_input')}
            </p>
            {/* The waveform represents machine activity: use the foreground color, without the emphasized blue. */}
            <div
              className="flex h-24 items-center"
              style={{ '--cmp-wave': 'var(--foreground)' } as CSSProperties}
            >
              <div className="flex w-full scale-y-[2.5]">
                <Waveform level={level} bars={24} fluid testId="onboarding-microphone-level" />
              </div>
            </div>
          </Card>
        }
        back={<BackButton onClick={onBack} />}
        footer={
          <ActionRow
            left={
              <Button data-testid="onboarding-skip-microphone" variant="ghost" onPress={onNext}>
                {t('onboarding.skip')}
              </Button>
            }
            beside={
              <Button variant="tertiary" onPress={() => setPickerOpen(true)}>
                {t('onboarding.microphone_answer_no')}
              </Button>
            }
            right={
              <Button
                isDisabled={!error && !ready}
                onPress={
                  error
                    ? () => {
                        resetCapture();
                        setAttempt((value) => value + 1);
                      }
                    : onNext
                }
              >
                {t(error ? 'onboarding.microphone_retry' : 'onboarding.answer_yes')}
              </Button>
            }
          />
        }
      >
        <StepTitle>{t(step.title)}</StepTitle>
        <StepDescription>{step.description ? t(step.description) : undefined}</StepDescription>
        {error ? (
          <Alert role="alert" status="danger" className="mt-4 w-fit">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{t('onboarding.microphone_failed')}</Alert.Title>
            </Alert.Content>
          </Alert>
        ) : (
          <p role="status" className="mt-10 text-base font-medium leading-[1.7] text-foreground">
            {t(heard ? 'onboarding.microphone_heard' : 'onboarding.microphone_prompt')}
          </p>
        )}

        <MicrophonePicker
          open={pickerOpen}
          onClose={() => setPickerOpen(false)}
          selectedDeviceId={deviceId}
          onSelect={(next) => {
            resetCapture();
            setDeviceId(next);
            setAttempt((value) => value + 1);
            void bridge().settings.update({ device: { microphoneDeviceId: next } });
            setPickerOpen(false);
          }}
        />
      </OnboardingSplit>
    </div>
  );
}
