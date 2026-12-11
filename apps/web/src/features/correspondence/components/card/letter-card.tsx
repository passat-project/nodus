import { useMemo, useRef, useState } from 'react';
import { Waypoints } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useCloseCard } from '../../../../app/shell/use-card-stack.js';
import { ApiError } from '../../../../shared/api-client.js';
import { useReadEntityNotifications } from '../../../../shared/api/read-entity-notifications.js';
import { useLetterConversation } from '../../../../shared/chat/chat-queries.js';
import { ChatSidePanel } from '../../../../shared/chat/chat-side-panel.js';
import {
  CardBranchSlot,
  CardBranchSplitter,
} from '../../../../shared/ui/entity-card/card-branch-slot.js';
import { CardDataColumn } from '../../../../shared/ui/entity-card/card-data-column.js';
import { CardDataSplitter } from '../../../../shared/ui/entity-card/card-data-splitter.js';
import { CardLayoutButton } from '../../../../shared/ui/entity-card/card-layout-button.js';
import { PANEL_HIDDEN_HINT } from '../../../../shared/ui/entity-card/card-width-hint.js';
import {
  CARD_TAB_WIDTH,
  solveCardWidths,
} from '../../../../shared/ui/entity-card/card-tabs-width.js';
import {
  resolveAutoDataWidths,
  useActionBarWidth,
} from '../../../../shared/ui/entity-card/use-action-bar-width.js';
import {
  mergeAllGroups,
  splitActiveTab,
} from '../../../../shared/ui/entity-card/card-tabs-actions.js';
import { usePanelExpanded } from '../../../../shared/lib/panel-expanded.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { DRAWER_WIDTH_TRANSITION } from '../../../../shared/ui/panel/drawer-motion.js';
import { useElementWidth } from '../../../../shared/ui/use-element-width.js';
import { useDeleteSpamLetter, useJoinLetter } from '../../api/letters-mutations.js';
import { useMarkLetterViewed } from '../../api/mark-letter-viewed.js';
import { useLetterDetail } from '../../api/letters-queries.js';
import { useCloseAfterRegistration } from '../../lib/use-close-after-registration.js';
import { useLetterBranch } from '../../lib/use-letter-branch.js';
import { useLetterBranchWidth } from '../../lib/use-letter-branch-width.js';
import { useLetterCardTabs } from '../../lib/use-letter-card-tabs.js';
import { SpamConfirmDialog } from '../spam-confirm-dialog.js';
import { InviteParticipantDialog } from './invite-participant-dialog.js';
import { LetterActionBar } from './letter-action-bar.js';
import { LetterAttributes } from './letter-attributes.js';
import { LetterAttachedRefsBlock } from './letter-attached-refs.js';
import { LetterCardSkeleton } from './letter-card-skeleton.js';
import { LetterFieldsBoard } from './letter-fields-board.js';
import { LetterResolutionBlock } from './letter-resolution-block.js';
import { LetterFilesBlock } from './letter-files-block.js';
import { LetterRelationsDrawer } from './letter-relations-drawer.js';
import { LetterSideTabs } from './letter-side-tabs.js';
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
  // Переходы ширины колонок включаем только после FLIP-раскрытия слайдера и
  // первого измерения ряда, чтобы не анимировать стартовую геометрию.
  const animateWidth = panelExpanded && rowWidth > 0;
  const branchWidth = useLetterBranchWidth({
    rowRef,
    panelRef: branchRef,
    chatRef: noChatRef,
  });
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
  const hasUserDataWidth = cardTabs.widths.data !== undefined;
  const { ref: actionBarRef, requiredWidth: requiredActionW } = useActionBarWidth(
    !isMobile && !hasUserDataWidth,
  );
  const { dataPref, dataMin } = resolveAutoDataWidths({
    requiredActionW,
    rowWidth,
    userWidth: cardTabs.widths.data,
  });

  const branchRendered =
    branch.open &&
    rowWidth >=
      CARD_TAB_WIDTH.dataMin + CARD_TAB_WIDTH.chatMin + Math.min(branchWidth.branchW, rowWidth / 2);
  // Передаём целевую ширину ветки в solver, чтобы плавный CSS-выезд не
  // пересчитывал раскладку на каждый кадр (#1266).
  const effectiveBranchW = branchRendered ? branchWidth.branchW : 0;
  const chatActive = state.groups.some((group) => group.active === 'chat');
  const panelRequested = cardTabs.panelOpen && chatActive && Boolean(conversation);
  const solved = useMemo(
    () =>
      solveCardWidths({
        rowWidth: Math.max(0, rowWidth - effectiveBranchW),
        dataEnabled: true,
        dataPref,
        dataMin,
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
      dataMin,
      dataPref,
      effectiveBranchW,
      panelRequested,
      rowWidth,
      state.groups,
    ],
  );
  const dataW = solved.dataW || 340;
  const dataMax = Math.max(
    320,
    rowWidth - effectiveBranchW - (solved.panelRendered ? 300 : 0) - 280,
  );

  useCloseAfterRegistration(letter, letterId, closeCard);

  if (!letter && error instanceof ApiError && error.status === 404) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {ui.letters.card.notFound}
      </div>
    );
  }
  if (isLoading || !letter || !prunedTabs) {
    return <LetterCardSkeleton dataW={dataW} />;
  }

  const onJoin = () => join.mutate(undefined, { onSuccess: activateChat });

  if (isMobile) {
    return (
      <>
        <MobileLetterCard
          letter={letter}
          conversation={conversation}
          joining={join.isPending}
          onJoin={onJoin}
          onInvite={() => setInviteOpen(true)}
          onDeleteSpam={() => setSpamOpen(true)}
          branch={branch}
        />
        <SpamConfirmDialog
          open={spamOpen}
          onCancel={() => setSpamOpen(false)}
          onConfirm={() => {
            setSpamOpen(false);
            closeCard();
            deleteSpam.mutate(letter.id);
          }}
        />
        <InviteParticipantDialog
          letterId={letter.id}
          open={inviteOpen}
          onOpenChange={setInviteOpen}
        />
      </>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div ref={rowRef} className="relative flex min-h-0 min-w-0 flex-1">
        <CardBranchSlot
          branchRef={branchRef}
          open={branchRendered}
          width={branchWidth.branchW}
          dragging={branchWidth.dragging}
          mounted={branch.mounted}
          animate={animateWidth}
        >
          <LetterRelationsDrawer
            rootId={branch.rootId}
            currentId={letterId}
            canManage={letter.canManageRelations}
            canBack={branch.canBack}
            onBack={branch.back}
            onNavigate={branch.navigate}
            onClose={branch.close}
          />
        </CardBranchSlot>

        <div
          ref={dataRef}
          className={cn(
            '@container relative flex min-h-0 shrink-0 flex-col border-r border-border',
            !dataDragging && animateWidth && DRAWER_WIDTH_TRANSITION,
          )}
          style={{ width: dataW, minWidth: CARD_TAB_WIDTH.dataMin }}
        >
          {branchRendered ? (
            <CardBranchSplitter
              onPointerDown={(event) =>
                branchWidth.onDividerDown(event, { floor: 280, widthFor: (w) => w })
              }
              onDoubleClick={branchWidth.onDividerReset}
            />
          ) : null}
          <CardDataColumn
            gutter={
              <button
                type="button"
                onClick={branch.toggle}
                aria-expanded={branch.open}
                aria-label={ui.letters.relations.toggle}
                title={ui.letters.relations.toggle}
                className={cn(
                  'rounded-lg p-1.5 transition-colors hover:bg-accent',
                  branch.open ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                <Waypoints className="size-4" strokeWidth={1.75} />
              </button>
            }
          >
            <LetterResolutionBlock letter={letter} />
            <LetterFieldsBoard letter={letter} />
            <LetterAttributes letter={letter} />
            <LetterAttachedRefsBlock letter={letter} />
            <LetterFilesBlock letter={letter} activeId={activeFileId} onOpen={openAttachment} />
          </CardDataColumn>
          <div
            ref={actionBarRef}
            className="flex h-16 min-w-0 shrink-0 items-center overflow-hidden border-t border-border bg-card px-5"
          >
            <LetterActionBar
              letter={letter}
              autoFitWidth={!hasUserDataWidth}
              onInvite={() => setInviteOpen(true)}
              onDeleteSpam={() => setSpamOpen(true)}
            />
          </div>
          <CardDataSplitter
            dataRef={dataRef}
            dataW={dataW}
            max={dataMax}
            onCommit={cardTabs.setDataWidth}
            onReset={() => cardTabs.setDataWidth(undefined)}
            onDraggingChange={setDataDragging}
          />
        </div>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <LetterSideTabs
            letter={letter}
            host={tabHost}
            sourceTabs={sourceTabs}
            tabs={prunedTabs}
            joining={join.isPending}
            panelOpen={cardTabs.panelOpen && chatActive}
            state={state}
            groupW={solved.groupW}
            collapsedGroupId={solved.collapsedGroupId}
            onStateChange={cardTabs.setState}
            onSplitTab={cardTabs.splitIntoTwo}
            onGroupWidthsChange={cardTabs.setGroupWidths}
            groupMin={(group) =>
              group.tabs.includes('chat')
                ? solved.panelRendered
                  ? CARD_TAB_WIDTH.chatMinWithPanel
                  : CARD_TAB_WIDTH.chatMin
                : CARD_TAB_WIDTH.groupMin
            }
            onActivate={onActivateTab}
            onClose={onCloseFile}
            onAddCustomTab={cardTabs.addCustomTab}
            onRemoveCustomTab={cardTabs.removeCustomTab}
            canHideTab={() => false}
            onJoin={onJoin}
            onPanelToggle={() => cardTabs.setPanelOpen(!cardTabs.panelOpen)}
            hintText={panelRequested && !solved.panelRendered ? PANEL_HIDDEN_HINT : undefined}
            layoutButton={
              <CardLayoutButton
                groupCount={state.groups.length}
                onSplit={() =>
                  cardTabs.splitIntoTwo(
                    splitActiveTab(state),
                    solved.groupW.reduce((sum, width) => sum + width, 0),
                  )
                }
                onMerge={() => cardTabs.setState(mergeAllGroups(state))}
              />
            }
          />
        </div>

        {conversation ? (
          <ChatSidePanel
            conversationId={conversation.id}
            conversation={conversation}
            open={solved.panelRendered}
            onClose={() => cardTabs.setPanelOpen(false)}
            title={ui.chat.aboutChat}
            headerClass="h-10"
            widthPx={CARD_TAB_WIDTH.panelW}
          />
        ) : null}
      </div>

      <SpamConfirmDialog
        open={spamOpen}
        onCancel={() => setSpamOpen(false)}
        onConfirm={() => {
          setSpamOpen(false);
          closeCard();
          deleteSpam.mutate(letter.id);
        }}
      />
      <InviteParticipantDialog
        letterId={letter.id}
        open={inviteOpen}
        onOpenChange={setInviteOpen}
      />
    </div>
  );
}
