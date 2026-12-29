import { useMemo, useRef, useState } from 'react';
import { ui } from '@nodus/contracts';

import { useCloseCard } from '../../../../app/shell/use-card-stack.js';
import { ApiError } from '../../../../shared/api-client.js';
import { useReadEntityNotifications } from '../../../../shared/api/read-entity-notifications.js';
import { useLetterConversation } from '../../../../shared/chat/chat-queries.js';
import { CardBranchSlot } from '../../../../shared/ui/entity-card/card-branch-slot.js';
import {
  CARD_TAB_WIDTH,
  solveCardWidths,
} from '../../../../shared/ui/entity-card/card-tabs-width.js';
import { useCardActionBarWidth } from '../../../../shared/ui/entity-card/use-action-bar-width.js';
import { usePanelExpanded } from '../../../../shared/lib/panel-expanded.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { useElementWidth } from '../../../../shared/ui/use-element-width.js';
import { useDeleteSpamLetter, useJoinLetter } from '../../api/letters-mutations.js';
import { useMarkLetterViewed } from '../../api/mark-letter-viewed.js';
import { useLetterDetail } from '../../api/letters-queries.js';
import { useCloseAfterRegistration } from '../../lib/use-close-after-registration.js';
import { useLetterBranch } from '../../lib/use-letter-branch.js';
import { useLetterBranchWidth } from '../../lib/use-letter-branch-width.js';
import { useLetterCardTabs } from '../../lib/use-letter-card-tabs.js';
import { useLetterChatPanel } from './use-letter-chat-panel.js';
import { LetterCardDialogs } from './letter-card-data-pane.js';
import { LetterCardDesktopBody } from './letter-card-desktop-body.js';
import { LetterCardSkeleton } from './letter-card-skeleton.js';
import { LetterRelationsDrawer } from './letter-relations-drawer.js';
import { MobileLetterCard } from './mobile-letter-card.js';
// Побочный эффект: превью ссылок на письма в чате (link-previews); карточка —
// eager-импорт стека, поэтому реестр заполнен на старте.
import '../letter-link-preview.js';

/**
 * Карточка письма (#55, U7; дизайн #56; области вкладок — #746, #637): слева
 * «ёлочка» связей и доска реквизитов с баром действий, справа — 1–2 области
 * вкладок («Письмо», «Чат», «История», закреплённые/личные источники, вложения)
 * и панель беседы. Ширины решает общий solver; порядок и вкладки — личные.
 */
export function LetterCard({ letterId }: { letterId: string }) {
  const isMobile = useIsMobile();
  const { data: letter, isLoading, error } = useLetterDetail(letterId);
  useReadEntityNotifications('letter', letterId);
  useMarkLetterViewed(letterId);
  const join = useJoinLetter(letterId);
  const deleteSpam = useDeleteSpamLetter();
  const closeCard = useCloseCard();
  const branch = useLetterBranch(letterId);
  const [spamOpen, setSpamOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  // При переключении письма в навигаторе ветки (replaceTopCard) сбрасываем диалоги (W16-06).
  const [prevLetterId, setPrevLetterId] = useState(letterId);
  if (prevLetterId !== letterId) {
    setPrevLetterId(letterId);
    setSpamOpen(false);
    setInviteOpen(false);
  }
  const { data: conversation } = useLetterConversation(
    letterId,
    Boolean(letter?.access.isParticipant),
  );
  const rowRef = useRef<HTMLDivElement>(null);
  const dataRef = useRef<HTMLDivElement>(null);
  const branchRef = useRef<HTMLDivElement>(null);
  const noChatRef = useRef<HTMLDivElement>(null);
  const rowWidth = useElementWidth(rowRef);
  const panelExpanded = usePanelExpanded();
  // Переходы ширины колонок включаем только после FLIP-раскрытия слайдера и первого измерения ряда.
  const animateWidth = panelExpanded && rowWidth > 0;
  const branchWidth = useLetterBranchWidth({ rowRef, panelRef: branchRef, chatRef: noChatRef });
  const [dataDragging, setDataDragging] = useState(false);

  const {
    tabHost,
    sourceTabs,
    prunedTabs,
    cardTabs,
    activeFileId,
    openAttachment,
    activateChat,
    onActivateTab,
    onCloseFile,
  } = useLetterCardTabs(letterId, letter);
  const { state } = cardTabs;
  const {
    actionBarRef,
    dataPref,
    dataMin,
    minWidth,
    compact: actionBarCompact,
  } = useCardActionBarWidth({
    enabled: !isMobile,
    rowWidth,
    userWidth: cardTabs.widths.data,
    paused: dataDragging,
  });

  // Ветка — первая уступка: при нехватке ширины сжимаем левую колонку до `minWidth`
  // (`floor`, включает компактный режим нижнего бара) и саму ветку до `CARD_TAB_WIDTH.branchW`,
  // чтобы на входящих письмах с широким нижним баром и на 1024–1440px «ёлочка» реально
  // открывалась и не схлопывалась при переходе по связям (#1887, #1994, как #1968).
  const minBranchW = Math.min(branchWidth.branchW, CARD_TAB_WIDTH.branchW);
  const availableForBranch = rowWidth - minWidth - CARD_TAB_WIDTH.chatMin;
  const branchRendered = branch.open && availableForBranch >= minBranchW;
  const effectiveBranchW = branchRendered
    ? Math.min(
        branchWidth.branchW,
        Math.max(minBranchW, Math.floor(rowWidth / 2)),
        availableForBranch,
      )
    : 0;
  const effectiveDataMin = branchRendered ? minWidth : dataMin;
  const chatActive = state.groups.some((group) => group.active === 'chat');
  // Панель «О чате» + вид поиска (#1846): состояние поверх `panelOpen`,
  // чтобы solver резервировал колонку и для standalone-поиска; смена письма
  // или активной вкладки сбрасывает поиск.
  const panel = useLetterChatPanel(letterId, conversation?.id ?? null, chatActive, cardTabs);
  const panelRequested = panel.requested;
  const solved = useMemo(
    () =>
      solveCardWidths({
        rowWidth: Math.max(0, rowWidth - effectiveBranchW),
        dataEnabled: true,
        dataPref,
        dataMin: effectiveDataMin,
        panelOpen: panelRequested,
        panelW: 300,
        groups: state.groups.map((group, index) => ({
          id: group.id,
          isChat: group.tabs.includes('chat'),
          prefW: cardTabs.widths.groups?.[index],
        })),
      }),
    [
      cardTabs.widths.groups,
      dataPref,
      effectiveBranchW,
      effectiveDataMin,
      panelRequested,
      rowWidth,
      state.groups,
    ],
  );
  const dataW = solved.dataW || 340;
  const dataMax = Math.max(
    minWidth,
    rowWidth - effectiveBranchW - (solved.panelRendered ? 300 : 0) - 280,
  );

  useCloseAfterRegistration(letter, letterId, closeCard);

  const isNotFound = !letter && error instanceof ApiError && error.status === 404;
  const onJoin = () => join.mutate(undefined, { onSuccess: activateChat });
  const onConfirmSpam = () => {
    setSpamOpen(false);
    closeCard();
    if (letter) deleteSpam.mutate(letter.id);
  };

  if (isMobile) {
    if (isNotFound) {
      return (
        <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
          {ui.letters.card.notFound}
        </div>
      );
    }
    if (isLoading || !letter || !prunedTabs) {
      return <LetterCardSkeleton dataW={dataW} />;
    }
    return (
      <>
        <MobileLetterCard
          key={letter.id}
          letter={letter}
          conversation={conversation}
          joining={join.isPending}
          onJoin={onJoin}
          onInvite={() => setInviteOpen(true)}
          onDeleteSpam={() => setSpamOpen(true)}
          branch={branch}
        />
        <LetterCardDialogs
          key={`dialogs:${letter.id}`}
          letterId={letter.id}
          spamOpen={spamOpen}
          onSpamOpenChange={setSpamOpen}
          onConfirmSpam={onConfirmSpam}
          inviteOpen={inviteOpen}
          onInviteOpenChange={setInviteOpen}
        />
      </>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div ref={rowRef} className="relative flex min-h-0 min-w-0 flex-1">
        {/* Левая панель ветки всегда смонтирована на десктопе (#1887): при
            переходах по связанным письмам через replaceTopCard она остаётся
            открытой и хранит историю «Назад», даже пока новое письмо грузится
            или вернуло 404; правая часть перемонтируется по key={letter.id}. */}
        <CardBranchSlot
          branchRef={branchRef}
          open={branchRendered}
          width={effectiveBranchW || branchWidth.branchW}
          dragging={branchWidth.dragging}
          mounted={branch.mounted}
          animate={animateWidth}
        >
          <LetterRelationsDrawer
            rootId={branch.rootId}
            currentId={letterId}
            canManage={letter?.canManageRelations ?? false}
            canBack={branch.canBack}
            onBack={branch.back}
            onNavigate={branch.navigate}
            onClose={branch.close}
          />
        </CardBranchSlot>

        {isNotFound ? (
          <div className="flex h-full min-w-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
            {ui.letters.card.notFound}
          </div>
        ) : isLoading || !letter || !prunedTabs ? (
          <div className="h-full min-w-0 flex-1">
            <LetterCardSkeleton dataW={dataW} />
          </div>
        ) : (
          <LetterCardDesktopBody
            letter={letter}
            prunedTabs={prunedTabs}
            branchOpen={branch.open}
            branchRendered={branchRendered}
            dataRef={dataRef}
            dataW={dataW}
            minWidth={minWidth}
            dataMax={dataMax}
            dataDragging={dataDragging}
            animateWidth={animateWidth}
            actionBarRef={actionBarRef}
            actionBarCompact={actionBarCompact}
            activeFileId={activeFileId}
            onOpenAttachment={openAttachment}
            onInvite={() => setInviteOpen(true)}
            onDeleteSpam={() => setSpamOpen(true)}
            onToggleBranch={branch.toggle}
            onBranchDividerDown={(event) =>
              branchWidth.onDividerDown(event, { floor: 280, widthFor: (w) => w })
            }
            onBranchDividerReset={branchWidth.onDividerReset}
            onDataWidthCommit={cardTabs.setDataWidth}
            onDataWidthReset={() => cardTabs.setDataWidth(undefined)}
            onDataDraggingChange={setDataDragging}
            chatPanel={panel}
            panelRequested={panelRequested}
            panelRendered={solved.panelRendered}
            tabHost={tabHost}
            sourceTabs={sourceTabs}
            joining={join.isPending}
            onJoin={onJoin}
            conversation={conversation}
            state={state}
            groupW={solved.groupW}
            collapsedGroupId={solved.collapsedGroupId}
            onStateChange={cardTabs.setState}
            onSplitTab={cardTabs.splitIntoTwo}
            onGroupWidthsChange={cardTabs.setGroupWidths}
            onActivateTab={onActivateTab}
            onCloseFile={onCloseFile}
            onAddCustomTab={cardTabs.addCustomTab}
            onRemoveCustomTab={cardTabs.removeCustomTab}
          />
        )}
      </div>

      {letter ? (
        <LetterCardDialogs
          key={letter.id}
          letterId={letter.id}
          spamOpen={spamOpen}
          onSpamOpenChange={setSpamOpen}
          onConfirmSpam={onConfirmSpam}
          inviteOpen={inviteOpen}
          onInviteOpenChange={setInviteOpen}
        />
      ) : null}
    </div>
  );
}
