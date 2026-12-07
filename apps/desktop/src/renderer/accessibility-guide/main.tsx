import { Button, Card } from '@heroui/react';
import { createRoot } from 'react-dom/client';

import appIcon from '../../../../../packages/assets/brand/icon/app-icon.svg';
import { bridge } from '../shared/bridge.js';
import { followSystemColorScheme } from '../shared/color-scheme.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { CloseIcon, GripIcon } from '../shared/icons.js';
import '../shared/theme.css';

function AccessibilityGuide() {
  const { t } = useDesktopLocalization();

  return (
    <Card className="h-dvh gap-2 rounded-none p-4" render={(props) => <main {...props} />}>
      <div data-drag className="flex min-h-7 items-center justify-between gap-3">
        <h1 className="text-base font-semibold">{t('accessibility_guide.title')}</h1>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={t('accessibility_guide.close')}
          onPress={() => void bridge().windows.closeSelf()}
        >
          <CloseIcon />
        </Button>
      </div>
      <p className="text-sm leading-5 text-muted">{t('accessibility_guide.instructions')}</p>
      <div
        data-testid="accessibility-drag-application"
        draggable
        className="flex min-h-12 cursor-grab items-center gap-2.5 rounded-xl border border-dashed border-border bg-surface-secondary px-3 text-sm active:cursor-grabbing"
        onDragStart={(event) => {
          event.preventDefault();
          bridge().permissions.dragApplication();
        }}
      >
        <img alt="" draggable={false} src={appIcon} className="size-7" />
        <span className="grow font-semibold">Pressay</span>
        <span className="flex items-center gap-1.5 text-muted">
          <GripIcon />
          {t('accessibility_guide.drag')}
        </span>
      </div>
      <p className="text-xs leading-4 text-muted">{t('accessibility_guide.alternative')}</p>
    </Card>
  );
}

followSystemColorScheme();
createRoot(document.getElementById('root') as HTMLElement).render(<AccessibilityGuide />);
