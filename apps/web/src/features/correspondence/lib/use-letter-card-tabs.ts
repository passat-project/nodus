import { useMemo, useState } from 'react';
import type { LetterDetail } from '@nodus/contracts';

import type { CardTabHostContext } from '../../../shared/card-tabs/card-tabs-model.js';
import { useCardSourceTabs } from '../../../shared/card-tabs/use-card-source-tabs.js';
import { useCardTabs } from '../../../shared/ui/entity-card/use-card-tabs.js';
import {
  activateTab,
  closeFileTab,
  fileIdOf,
  fileTabId,
  initialTabs,
  openFileTab,
  pruneFileTabs,
  type LetterTabId,
  type LetterTabsState,
} from './letter-tabs.js';
import { useLetterHostActive } from './use-letter-host-active.js';

/** Стабильные вкладки письма; файлы — динамические. */
const LETTER_STABLE_TABS = ['body', 'chat', 'history'] as const;

/** Стартовая вкладка: «Письмо»; у письма без документа участнику — сразу «Чат». */
function defaultTabOf(letter: LetterDetail): LetterTabId {
  return letter.body.kind === 'none' && letter.access.isParticipant ? 'chat' : 'body';
}

/**
 * Состояние вкладок карточки письма (#55, #746, #637): объединяет системные вкладки,
 * закреплённые типом и личные вкладки-источники, файловые вкладки и личные prefs.
 */
export function useLetterCardTabs(letterId: string, letter: LetterDetail | undefined) {
  const [tabsState, setTabsState] = useState<LetterTabsState | null>(null);
  // Синхронный сброс вкладок при смене письма (как useTaskTabs #1879/#1887):
  // без кадра со старым active/файлами прошлого письма до эффекта.
  const [tabsForLetterId, setTabsForLetterId] = useState(letterId);
  if (tabsForLetterId !== letterId) {
    setTabsForLetterId(letterId);
    setTabsState(null);
  }
  const tabHost: CardTabHostContext = useMemo(
    () => ({ hostKind: 'letter', recordId: letterId, projectId: letter?.project?.id ?? null }),
    [letter?.project?.id, letterId],
  );
  const sourceTabs = useCardSourceTabs({ host: tabHost, defaultTabs: letter?.defaultTabs });
  const stableTabs = useMemo(
    () => [...LETTER_STABLE_TABS, ...sourceTabs.runtimeIds],
    [sourceTabs.runtimeIds],
  );

  const tabs = tabsState ?? (letter ? initialTabs(defaultTabOf(letter)) : null);
  const attachmentIds = letter?.attachments.map((file) => file.id) ?? [];
  const prunedTabs = tabs ? pruneFileTabs(tabs, attachmentIds) : null;
  const cardTabs = useCardTabs({
    kind: 'letter',
    stableTabs,
    fileTabs: (prunedTabs?.files ?? []).map(fileTabId),
    defaultActive: letter ? defaultTabOf(letter) : 'body',
    requestedActive:
      prunedTabs?.active && fileIdOf(prunedTabs.active) ? prunedTabs.active : undefined,
    // Сброс движка при смене письма (и при приходе данных, когда переход по
    // связи начинался со скелетона): новая карточка стартует со своей
    // дефолтной/сохранённой активной вкладки, а не с вкладки прошлого письма (#1887).
    resetKey: letter ? letterId : undefined,
  });
  useLetterHostActive(
    cardTabs.state.groups,
    cardTabs.state.focusGroupId,
    prunedTabs?.active,
    setTabsState,
  );

  const updateTabs = (change: (state: LetterTabsState) => LetterTabsState) => {
    if (!letter) return;
    setTabsState((current) =>
      change(pruneFileTabs(current ?? initialTabs(defaultTabOf(letter)), attachmentIds)),
    );
  };

  const bodyAttachmentId = letter && letter.body.kind !== 'none' ? letter.body.attachmentId : null;
  const activeFileId = prunedTabs
    ? (fileIdOf(prunedTabs.active) ?? (prunedTabs.active === 'body' ? bodyAttachmentId : null))
    : null;

  const openAttachment = (attachmentId: string) => {
    updateTabs((current) =>
      attachmentId === bodyAttachmentId
        ? activateTab(current, 'body')
        : openFileTab(current, attachmentId),
    );
    if (attachmentId === bodyAttachmentId) cardTabs.activate('body');
  };

  const activateChat = () => {
    updateTabs((current) => activateTab(current, 'chat'));
    cardTabs.activate('chat');
  };

  return {
    tabHost,
    sourceTabs,
    prunedTabs,
    cardTabs,
    activeFileId,
    openAttachment,
    activateChat,
    onActivateTab: (tab: LetterTabId) => updateTabs((current) => activateTab(current, tab)),
    onCloseFile: (attachmentId: string) =>
      updateTabs((current) => closeFileTab(current, attachmentId)),
  };
}
