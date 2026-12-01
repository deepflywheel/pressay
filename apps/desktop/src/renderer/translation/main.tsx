import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { followSystemColorScheme } from '../shared/color-scheme.js';
import { TranslationPicker } from './picker.js';
import '../shared/theme.css';
import '../shared/overlay.css';
import '../shared/transparent-window.css';
import './picker.css';

followSystemColorScheme();
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <TranslationPicker />
  </StrictMode>,
);
