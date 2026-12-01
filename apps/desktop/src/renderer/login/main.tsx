import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { OnboardingContent, OnboardingShell } from '../shared/onboarding-shell.js';
import { SignInForm } from '../shared/sign-in.js';
import { bridge } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { StartupAdmissionGate } from '../shared/admission-gate.js';
import '../shared/theme.css';
import { installEditableFocusProbe } from '../shared/editable-focus-probe.js';
import { followSystemColorScheme } from '../shared/color-scheme.js';

function App(): ReactNode {
  useDesktopLocalization();
  return (
    <OnboardingShell stage="signUp" platform={bridge().app.getPlatform()}>
      {/* Same layout as the website login page: background image for the entire window, card centered. */}
      <section className="onboarding-backdrop h-full">
        <OnboardingContent className="onboarding-complete">
          <SignInForm />
        </OnboardingContent>
      </section>
    </OnboardingShell>
  );
}

installEditableFocusProbe();
followSystemColorScheme();
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <StartupAdmissionGate>
      <App />
    </StartupAdmissionGate>
  </StrictMode>,
);
