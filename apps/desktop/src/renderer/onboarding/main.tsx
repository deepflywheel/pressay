import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { StartupAdmissionGate } from '../shared/admission-gate.js';
import '../shared/theme.css';
import { installEditableFocusProbe } from '../shared/editable-focus-probe.js';
import { followSystemColorScheme } from '../shared/color-scheme.js';
// The recording indicator on the practice page represents the embedded form of the capsule itself, with a style identical to that of the capsule window.
import '../shared/overlay.css';

import { OnboardingApp } from './app.js';

installEditableFocusProbe();
followSystemColorScheme();
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <StartupAdmissionGate>
      <OnboardingApp />
    </StartupAdmissionGate>
  </StrictMode>,
);
