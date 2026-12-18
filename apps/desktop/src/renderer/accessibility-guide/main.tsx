import { Button, Card } from '@heroui/react';
import { createRoot } from 'react-dom/client';

import appIcon from '../../../../../packages/assets/brand/icon/app-icon.svg';
import { bridge } from '../shared/bridge.js';
import { followSystemColorScheme } from '../shared/color-scheme.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { ArrowUpIcon, CloseIcon, GripIcon } from '../shared/icons.js';
import '../shared/theme.css';

function AccessibilityGuide() {
  const { t } = useDesktopLocalization();

  return (
    <Card
      className="h-dvh gap-1.5 rounded-none border border-border px-3.5 py-2.5"
      render={(props) => <main {...props} />}
    >
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h1 className="flex items-center gap-2 text-sm font-semibold leading-tight">
          <ArrowUpIcon className="shrink-0 text-foreground" size={18} />
          {t('accessibility_guide.title')}
        </h1>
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
      <div
        data-testid="accessibility-drag-application"
        draggable
        className="flex min-h-10 cursor-grab items-center gap-2.5 rounded-xl border border-dashed border-border bg-surface-secondary px-3 text-sm active:cursor-grabbing"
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
      <p className="text-xs leading-4 text-muted">{t('accessibility_guide.instructions')}</p>
    </Card>
  );
}

followSystemColorScheme();
createRoot(document.getElementById('root') as HTMLElement).render(<AccessibilityGuide />);
