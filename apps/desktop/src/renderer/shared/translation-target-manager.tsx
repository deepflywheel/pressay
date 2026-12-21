import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Card, Tooltip, createListActions } from '@heroui/react';
import { DropIndicator, GridList, GridListItem, useDragAndDrop } from 'react-aria-components';
import { ArrowLeftIcon, ChevronDownIcon, GripIcon, PlusIcon, TrashIcon } from './icons.js';
import { findLanguage, OUTPUT_LANGUAGES } from '@pressay/contracts';
import { bridge } from './bridge.js';
import { useDesktopLocalization } from './i18n.js';
import { LanguagePickerContent } from './language-picker.js';
import { Modal, ModalBody } from './modal.js';
import { Capsule } from './capsule.js';
import './overlay.css';

type TargetItem = { id: string; name: string };

export function useTranslationTargetEditor(stored: readonly string[], suggestion?: string) {
  // A suggestion is local until accepted. Clearing the list must leave it empty.
  const [offerSuggestion, setOfferSuggestion] = useState(stored.length === 0);
  const suggested = offerSuggestion && stored.length === 0 ? suggestion : undefined;
  const languages = suggested ? [suggested] : stored;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const saving = useRef(false);
  const save = async (next: string[]): Promise<boolean> => {
    if (saving.current) return false;
    if (suggested && !next.length) {
      setOfferSuggestion(false);
      setFailed(false);
      return true;
    }
    saving.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const receipt = await bridge().settings.update({
        preferences: { translationLanguages: next },
      });
      if (JSON.stringify(receipt.preferences.translationLanguages) !== JSON.stringify(next))
        throw new Error('翻译目标未保存');
      setOfferSuggestion(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return { languages, busy, failed, save, suggested };
}

export function TranslationTargetManager({
  editor,
  onClose,
}: {
  editor: ReturnType<typeof useTranslationTargetEditor>;
  onClose?: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const { languages, busy, failed, save } = editor;
  const inline = !onClose;
  const [catalog, setCatalog] = useState(false);
  const order = JSON.stringify(languages);
  const currentOrder = useRef(order);
  useLayoutEffect(() => {
    currentOrder.current = order;
  }, [order]);
  const dragOrder = useRef<string | null>(null);
  const items = languages.map((id) => ({ id, name: findLanguage(id)?.native ?? id }));
  const { dragAndDropHooks } = useDragAndDrop<TargetItem>({
    isDisabled: busy || items.length < 2,
    getItems: (_keys, dragged) => dragged.map((item) => ({ 'text/plain': item.name })),
    renderDragPreview: (dragged) => (
      <Card
        data-testid="translation-drag-preview"
        className="flex-row items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm text-foreground shadow-none"
      >
        <GripIcon size={14} className="text-muted" />
        <span>{dragged[0]?.['text/plain']}</span>
      </Card>
    ),
    onDragStart: () => {
      dragOrder.current = currentOrder.current;
    },
    onReorder: (event) => {
      if (dragOrder.current !== currentOrder.current || busy) return;
      const actions = createListActions<TargetItem, never>(
        { getKey: (item) => item.id },
        (update) => {
          const next = update({ items, selectedKeys: new Set(), filterText: '' });
          void save(next.items.map((item) => item.id));
        },
      );
      if (event.target.dropPosition === 'before') actions.moveBefore(event.target.key, event.keys);
      else if (event.target.dropPosition === 'after')
        actions.moveAfter(event.target.key, event.keys);
    },
    renderDropIndicator: (target) => (
      <DropIndicator
        target={target}
        className="relative h-0 after:absolute after:inset-x-0 after:top-0 after:h-0.5 after:bg-accent"
      />
    ),
  });
  const catalogContent = (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="mb-1 w-fit"
        isDisabled={busy}
        onPress={() => setCatalog(false)}
      >
        <ArrowLeftIcon />
        {t('targets.back')}
      </Button>
      <LanguagePickerContent
        title={t('modes.target')}
        selected={languages}
        catalog={OUTPUT_LANGUAGES}
        max={3}
        isDisabled={busy}
        onClose={() => setCatalog(false)}
        onChange={(next) => {
          const added = next.find((code) => !languages.includes(code));
          const ordered = added ? [added, ...next.filter((code) => code !== added)] : next;
          void save(ordered).then((ok) => {
            if (ok) setCatalog(false);
          });
        }}
      />
    </>
  );
  const ListSurface = inline ? 'div' : Card;
  const listContent = (
    <ModalBody className="mt-2 space-y-4">
      {!inline ? (
        <Card
          className="relative flex min-h-28 items-center justify-center gap-3 overflow-hidden p-4"
          aria-hidden="true"
        >
          <img
            src="./artwork/backdrop.webp"
            alt=""
            className="absolute inset-0 size-full object-cover dark:hidden"
          />
          <img
            src="./artwork/backdrop-dark.webp"
            alt=""
            className="absolute inset-0 hidden size-full object-cover dark:block"
          />
          <div className="dark relative flex items-center gap-3 rounded-xl bg-overlay px-3 py-2 text-sm text-foreground shadow-overlay">
            <span>
              {t('modes.target_value', {
                language: items[0]?.name ?? findLanguage('en-US')!.native,
              })}
            </span>
            <ChevronDownIcon size={14} />
          </div>
          <div className="relative pointer-events-none" inert>
            <Capsule
              presentation="recording"
              capturing={false}
              level={0}
              durationNotice={null}
              listeningLabel={t('capsule.listening')}
              refiningLabel={t('capsule.refining')}
              completeLabel={t('capsule.complete')}
              durationWarningLabel={t('recording.one_minute_left')}
              durationUrgentLabel={(count) => t('recording.seconds_left', { count })}
              abortLabel={t('capsule.abort')}
              finishLabel={t('capsule.finish')}
              onStopRecording={() => {}}
              onAbort={() => {}}
            />
          </div>
        </Card>
      ) : null}
      <ListSurface className="gap-0 p-1">
        <GridList
          autoFocus
          aria-label={t('targets.order')}
          items={items}
          selectionMode="none"
          dragAndDropHooks={dragAndDropHooks}
          dependencies={[busy, order]}
          className="outline-none"
          renderEmptyState={() => (
            <p className="px-3 py-4 text-sm text-muted">{t('targets.empty')}</p>
          )}
        >
          {(item) => (
            <GridListItem
              id={item.id}
              textValue={item.name}
              className="group relative flex min-h-10 items-center gap-2 rounded-xl py-1 pl-8 pr-1 text-foreground outline-none hover:bg-default focus-visible:ring-2 focus-visible:ring-focus"
            >
              <Button
                slot="drag"
                size="sm"
                variant="ghost"
                isIconOnly
                isDisabled={busy || items.length < 2}
                aria-label={t('targets.move', { language: item.name })}
                className="absolute left-0 cursor-grab text-muted hover:bg-surface hover:text-foreground hover:shadow-surface opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 group-data-[dragging]:opacity-100 [@media(hover:none)]:opacity-100 active:cursor-grabbing"
              >
                <GripIcon size={14} />
              </Button>
              <span data-user-content lang={item.id} className="min-w-0 flex-1 text-sm">
                {item.name}
              </span>
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                isDisabled={busy}
                aria-label={t('targets.remove', { language: item.name })}
                className="text-muted hover:bg-surface hover:text-foreground hover:shadow-surface opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 [@media(hover:none)]:opacity-100"
                onPress={() => void save(languages.filter((code) => code !== item.id))}
              >
                <TrashIcon size={14} />
              </Button>
            </GridListItem>
          )}
        </GridList>
        <Tooltip isDisabled={languages.length < 3}>
          <Tooltip.Trigger
            role="group"
            aria-label={t('targets.add')}
            tabIndex={languages.length >= 3 ? 0 : -1}
            className="m-1 block"
          >
            <Button
              size="sm"
              variant="ghost"
              fullWidth
              className="justify-start"
              isDisabled={busy || languages.length >= 3}
              onPress={() => setCatalog(true)}
            >
              <PlusIcon />
              {t('targets.add')}
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content className="max-w-xs">{t('targets.limit')}</Tooltip.Content>
        </Tooltip>
      </ListSurface>
    </ModalBody>
  );
  const failure = failed ? (
    <p role="alert" className="mt-2 text-sm text-danger">
      {t('targets.save_failed')}
    </p>
  ) : null;
  const content = (
    <>
      {catalog ? catalogContent : listContent}
      {failure}
    </>
  );
  if (inline)
    return (
      <div className="w-full" data-testid="onboarding-translation-targets">
        {listContent}
        {catalog ? null : failure}
        {catalog ? (
          <Modal
            open
            title={t('targets.add')}
            description={t('modes.targets_description')}
            onClose={() => setCatalog(false)}
            isDismissable={!busy}
          >
            {catalogContent}
            {failure}
          </Modal>
        ) : null}
      </div>
    );
  return (
    <Modal
      open
      title={catalog ? t('targets.add') : t('modes.target')}
      description={catalog ? t('modes.targets_description') : t('targets.description')}
      onClose={() => {
        if (catalog) setCatalog(false);
        else onClose();
      }}
      isDismissable={!busy}
    >
      {content}
    </Modal>
  );
}
