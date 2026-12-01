import { useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  Button,
  Description,
  EmptyState as HeroEmptyState,
  Label,
  ListBox,
  Meter,
  Skeleton,
} from '@heroui/react';

import { bridge } from './bridge.js';
import { Modal, ModalBody } from './modal.js';
import { useDesktopLocalization } from './i18n.js';

/**
 * Microphone selector.
 *
 * It is not a dropdown list, because the question of "which microphone to choose" cannot be easily determined just by looking at the name.
 * Users can't tell whether the "MacBook Pro microphone" or a virtual audio device is actually capturing sound.
 * So, the level bar that is selected will open in real time: if the bar remains unchanged, it will switch to the next one.
 * The basis for judgment is visible feedback, not the device name.
 *
 * Selected items take effect immediately, without a save button—this is a one-step operation. An additional confirmation is just an extra click.
 */

/** The system's default device is represented by an empty string, corresponding to `microphoneDeviceId: null` in the settings. */
const SYSTEM_DEFAULT_ID = '';
/** The key of the list item cannot be an empty string: The system will automatically assign a different key to the default item to avoid conflicts with the actual deviceId. */
const SYSTEM_DEFAULT_KEY = 'system-default';

interface DeviceOption {
  readonly deviceId: string;
  readonly label: string;
  readonly hint: string | null;
}

/** Use the device name to infer the type, providing users with an additional clue for identification. */
function describeDevice(label: string): string | null {
  const lower = label.toLowerCase();
  if (lower.includes('bluetooth') || lower.includes('airpods') || lower.includes('蓝牙')) {
    return '蓝牙麦克风';
  }
  if (lower.includes('usb') || lower.includes('external')) return '外接麦克风';
  if (lower.includes('macbook') || lower.includes('built-in') || lower.includes('内置')) {
    return '推荐';
  }
  return null;
}

export function MicrophonePicker({
  open,
  onClose,
  selectedDeviceId,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  /** null indicates following the system default. */
  selectedDeviceId: string | null;
  onSelect: (deviceId: string | null) => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const platform = bridge().app.getPlatform();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [permissionDenied, setPermissionDenied] = useState(false);
  /** Before reading the device list for the first time is Skeleton, and it flashes "No microphone detected" first. */
  const [loaded, setLoaded] = useState(false);
  const activeId = selectedDeviceId ?? SYSTEM_DEFAULT_ID;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const load = async (): Promise<void> => {
      try {
        // When there is no microphone permission, enumerateDevices will return a batch of placeholder devices with an empty label.
        // First, fetch the stream once to obtain permissions, so that the list has readable names.
        const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
        probe.getTracks().forEach((track) => track.stop());
        const all = await navigator.mediaDevices.enumerateDevices();
        if (!cancelled) setDevices(all.filter((device) => device.kind === 'audioinput'));
      } catch {
        if (!cancelled) setPermissionDenied(true);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    };

    void load();
    navigator.mediaDevices.addEventListener('devicechange', load);
    return () => {
      cancelled = true;
      navigator.mediaDevices.removeEventListener('devicechange', load);
    };
  }, [open]);

  const options = useMemo<DeviceOption[]>(() => {
    const systemDefaultLabel = devices[0]?.label ?? '';
    return [
      {
        deviceId: SYSTEM_DEFAULT_ID,
        label: '自动检测',
        hint: systemDefaultLabel
          ? t('microphone.system_default', { device: systemDefaultLabel })
          : '使用系统默认麦克风',
      },
      ...devices
        // System default items are already listed separately. Here, alias entries such as default/communications have been removed.
        .filter((device) => device.deviceId !== 'default' && device.deviceId !== 'communications')
        .map((device) => ({
          deviceId: device.deviceId,
          label: device.label || '未知设备',
          hint: describeDevice(device.label),
        })),
    ];
  }, [devices, t]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="麦克风"
      description="选中哪个就试听哪个。指示条不动，就换下一个试试。"
    >
      <ModalBody className="max-h-[368px]">
        {permissionDenied ? (
          <EmptyState
            title="没有麦克风权限"
            description={
              platform === 'win32'
                ? '到「设置 → 隐私和安全性 → 麦克风」里打开，然后回到这里。'
                : '到「系统设置 → 隐私与安全性 → 麦克风」里打开，然后回到这里。'
            }
            action={{
              label: '打开系统设置',
              onClick: () => void bridge().permissions.openSettings('microphone'),
            }}
          />
        ) : !loaded ? (
          <DeviceSkeleton status={t('microphone.loading')} />
        ) : options.length <= 1 ? (
          <EmptyState title="没有检测到麦克风" description="检查设备连接，或插上一个外接麦克风。" />
        ) : (
          // HeroUI Radio List: The direction keys only move the focus, and selection requires pressing Enter or clicking. Selection takes effect immediately and the list closes; it cannot be switched on by mere proximity.
          <ListBox
            aria-label="麦克风"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[activeId || SYSTEM_DEFAULT_KEY]}
            onSelectionChange={(keys) => {
              const [key] = keys === 'all' ? [] : [...keys];
              if (key === undefined) return;
              onSelect(key === SYSTEM_DEFAULT_KEY ? null : String(key));
            }}
            className="p-0"
          >
            {options.map((option) => (
              <DeviceRow
                key={option.deviceId || SYSTEM_DEFAULT_KEY}
                option={option}
                active={option.deviceId === activeId}
              />
            ))}
          </ListBox>
        )}
      </ModalBody>
    </Modal>
  );
}

function DeviceRow({ option, active }: { option: DeviceOption; active: boolean }): ReactNode {
  return (
    <ListBox.Item
      id={option.deviceId || SYSTEM_DEFAULT_KEY}
      textValue={option.label}
      className="gap-3 px-3 py-2.5"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <Label className="truncate">{option.label}</Label>
        {option.hint ? <Description className="truncate">{option.hint}</Description> : null}
      </span>

      {/* Only the selected devices will be connected: Turning on multiple microphones at the same time is unnecessary and will cause the indicator lights to stay on constantly. */}
      {active ? <LevelMeter deviceId={option.deviceId} /> : null}
      <ListBox.ItemIndicator />
    </ListBox.Item>
  );
}

/**
 * Real-time level: HeroUI `Meter`. This is the reason why the selector exists at all.
 * It makes it possible to visually determine whether this device is present or not.
 * The radio is a machine activity, filling with a neutral color, without emphasizing the blue.
 */
function LevelMeter({ deviceId }: { deviceId: string }): ReactNode {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let audioContext: AudioContext | null = null;
    let frame = 0;
    let disposed = false;

    const start = async (): Promise<void> => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        });
        if (disposed) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        audioContext = new AudioContext();
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 512;
        audioContext.createMediaStreamSource(stream).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);

        const tick = (): void => {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) sum += sample * sample;
          const next = Math.min(1, Math.pow(Math.sqrt(sum / samples.length) * 6, 0.7));
          // Percentage-based: No re-rendering if the volume remains unchanged.
          setLevel(Math.round(next * 100));
          frame = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        // Device occupied or permission revoked: No error message displayed, the notification remains unchanged, which is the answer.
      }
    };

    void start();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      void audioContext?.close();
    };
  }, [deviceId]);

  return (
    <Meter
      aria-label="麦克风输入"
      value={level}
      size="sm"
      color="default"
      className="w-12 shrink-0"
    >
      <Meter.Track>
        <Meter.Fill />
      </Meter.Track>
    </Meter>
  );
}

/**
 * Device list read as placeholder: three lines of HeroUI isomorphic to the device lines `Skeleton`.
 * The skeleton block is hidden from screen readers, with a short status announcement from the same block.
 */
function DeviceSkeleton({ status }: { status: string }): ReactNode {
  return (
    <div data-testid="microphone-skeleton" aria-busy="true">
      <p role="status" className="sr-only">
        {status}
      </p>
      <div aria-hidden className="flex flex-col gap-1">
        {[0.55, 0.7, 0.45].map((width) => (
          <div key={width} className="flex flex-col gap-2 px-3 py-3">
            <Skeleton className="h-3.5 rounded-lg" style={{ width: `${width * 100}%` }} />
            <Skeleton className="h-3 w-1/3 rounded-lg" />
          </div>
        ))}
      </div>
    </div>
  );
}

function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: { label: string; onClick: () => void };
}): ReactNode {
  return (
    <HeroEmptyState className="px-4 py-10 text-center">
      <div className="text-base font-semibold tracking-tight text-foreground">{title}</div>
      <p className="mt-1 text-sm text-muted">{description}</p>
      {action ? (
        <Button variant="tertiary" size="sm" className="mt-4" onPress={action.onClick}>
          {action.label}
        </Button>
      ) : null}
    </HeroEmptyState>
  );
}
