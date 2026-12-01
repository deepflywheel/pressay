export interface GlobalInputRuntimeControls {
  readonly start: () => Promise<void>;
  readonly suspend: () => void;
  readonly isShuttingDown: () => boolean;
}

export interface ProfileInputCoordinator {
  prepare(): Promise<boolean>;
  monitor(initiallyBlocked: boolean, controls: GlobalInputRuntimeControls): NodeJS.Timeout | null;
}
