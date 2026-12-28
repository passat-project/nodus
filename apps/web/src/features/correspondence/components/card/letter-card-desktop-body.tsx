import type { ComponentProps, PointerEvent, RefObject } from 'react';
import { ui, type ConversationListItem, type LetterDetail } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { CardTabHostContext } from '../../../../shared/card-tabs/card-tabs-model.js';
import type { CardSourceTabsBundle } from '../../../../shared/card-tabs/use-card-source-tabs.js';
import { ChatSidePanel } from '../../../../shared/chat/chat-side-panel.js';
import { CardBranchSplitter } from '../../../../shared/ui/entity-card/card-branch-slot.js';
import { CardDataSplitter } from '../../../../shared/ui/entity-card/card-data-splitter.js';
import { CardLayoutButton } from '../../../../shared/ui/entity-card/card-layout-button.js';
import {
  mergeAllGroups,
  splitActiveTab,
} from '../../../../shared/ui/entity-card/card-tabs-actions.js';
import { CARD_TAB_WIDTH } from '../../../../shared/ui/entity-card/card-tabs-width.js';
import type { CardTabsState } from '../../../../shared/ui/entity-card/card-tabs-types.js';
import { PANEL_HIDDEN_HINT } from '../../../../shared/ui/entity-card/card-width-hint.js';
import { DRAWER_WIDTH_TRANSITION } from '../../../../shared/ui/panel/drawer-motion.js';
import type { LetterTabId, LetterTabsState } from '../../lib/letter-tabs.js';
import { LetterCardDataPane } from './letter-card-data-pane.js';
import { LetterSideTabs } from './letter-side-tabs.js';
import type { useLetterChatPanel } from './use-letter-chat-panel.js';

/** Правая десктопная часть карточки письма (панель данных, вкладки, «О чате»).
 *  Отделена от `CardBranchSlot` (#1887): при переходах по связям в «ёлочке»
 *  правые панели перемонтируются по `key={letter.id}`, а левая панель ветки
 *  остаётся смонтированной без закрытия и потери истории «Назад». */
export interface LetterCardDesktopBodyProps {
  letter: LetterDetail;
  prunedTabs: LetterTabsState;
  branchOpen: boolean;
  branchRendered: boolean;
  dataRef: RefObject<HTMLDivElement | null>;
  dataW: number;
  minWidth: number;
  dataMax: number;
  dataDragging: boolean;
  animateWidth: boolean;
  actionBarRef: ComponentProps<typeof LetterCardDataPane>['actionBarRef'];
  actionBarCompact: boolean;
  activeFileId: string | null;
  onOpenAttachment: (attachmentId: string) => void;
  onInvite: () => void;
  onDeleteSpam: () => void;
  onToggleBranch: () => void;
  onBranchDividerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onBranchDividerReset: () => void;
  onDataWidthCommit: (width: number) => void;
  onDataWidthReset: () => void;
  onDataDraggingChange: (dragging: boolean) => void;
  chatPanel: ReturnType<typeof useLetterChatPanel>;
  panelRequested: boolean;
  panelRendered: boolean;
  tabHost: CardTabHostContext;
  sourceTabs: CardSourceTabsBundle;
  joining: boolean;
  onJoin: () => void;
  conversation?: ConversationListItem;
  state: CardTabsState;
  groupW: number[];
  collapsedGroupId: string | null;
  onStateChange: (next: CardTabsState) => void;
  onSplitTab: (next: CardTabsState, areaWidth: number) => void;
  onGroupWidthsChange: (widths: number[]) => void;
  onActivateTab: (tab: LetterTabId) => void;
  onCloseFile: (attachmentId: string) => void;
  onAddCustomTab: ComponentProps<typeof LetterSideTabs>['onAddCustomTab'];
  onRemoveCustomTab: ComponentProps<typeof LetterSideTabs>['onRemoveCustomTab'];
}

/** Отрисовывает колонку данных письма, области вкладок и панель беседы. */
export function LetterCardDesktopBody({
  letter,
  prunedTabs,
  branchOpen,
  branchRendered,
  dataRef,
  dataW,
  minWidth,
  dataMax,
  dataDragging,
  animateWidth,
  actionBarRef,
  actionBarCompact,
  activeFileId,
  onOpenAttachment,
  onInvite,
  onDeleteSpam,
  onToggleBranch,
  onBranchDividerDown,
  onBranchDividerReset,
  onDataWidthCommit,
  onDataWidthReset,
  onDataDraggingChange,
  chatPanel,
  panelRequested,
  panelRendered,
  tabHost,
  sourceTabs,
  joining,
  onJoin,
  conversation,
  state,
  groupW,
  collapsedGroupId,
  onStateChange,
  onSplitTab,
  onGroupWidthsChange,
  onActivateTab,
  onCloseFile,
  onAddCustomTab,
  onRemoveCustomTab,
}: LetterCardDesktopBodyProps) {
  return (
    <>
      <div
        ref={dataRef}
        className={cn(
          '@container relative flex min-h-0 shrink-0 flex-col border-r border-border',
          !dataDragging && animateWidth && DRAWER_WIDTH_TRANSITION,
        )}
        style={{ width: dataW, minWidth }}
      >
        {branchRendered ? (
          <CardBranchSplitter
            onPointerDown={onBranchDividerDown}
            onDoubleClick={onBranchDividerReset}
          />
        ) : null}
        <LetterCardDataPane
          key={letter.id}
          letter={letter}
          branchOpen={branchOpen}
          onToggleBranch={onToggleBranch}
          activeFileId={activeFileId}
          onOpenAttachment={onOpenAttachment}
          actionBarRef={actionBarRef}
          compact={actionBarCompact}
          onInvite={onInvite}
          onDeleteSpam={onDeleteSpam}
        />
        <CardDataSplitter
          dataRef={dataRef}
          dataW={dataW}
          min={minWidth}
          max={dataMax}
          onCommit={onDataWidthCommit}
          onReset={onDataWidthReset}
          onDraggingChange={onDataDraggingChange}
        />
      </div>

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <LetterSideTabs
          key={letter.id}
          letter={letter}
          host={tabHost}
          sourceTabs={sourceTabs}
          tabs={prunedTabs}
          joining={joining}
          {...chatPanel.sideTabsProps}
          state={state}
          groupW={groupW}
          collapsedGroupId={collapsedGroupId}
          onStateChange={onStateChange}
          onSplitTab={onSplitTab}
          onGroupWidthsChange={onGroupWidthsChange}
          groupMin={(group) =>
            group.tabs.includes('chat')
              ? panelRendered
                ? CARD_TAB_WIDTH.chatMinWithPanel
                : CARD_TAB_WIDTH.chatMin
              : CARD_TAB_WIDTH.groupMin
          }
          onActivate={onActivateTab}
          onClose={onCloseFile}
          onAddCustomTab={onAddCustomTab}
          onRemoveCustomTab={onRemoveCustomTab}
          canHideTab={() => false}
          onJoin={onJoin}
          hintText={panelRequested && !panelRendered ? PANEL_HIDDEN_HINT : undefined}
          layoutButton={
            <CardLayoutButton
              groupCount={state.groups.length}
              onSplit={() =>
                onSplitTab(
                  splitActiveTab(state),
                  groupW.reduce((sum, width) => sum + width, 0),
                )
              }
              onMerge={() => onStateChange(mergeAllGroups(state))}
            />
          }
        />
      </div>

      {conversation ? (
        <ChatSidePanel
          conversationId={conversation.id}
          conversation={conversation}
          {...chatPanel.sidePanelProps(panelRendered)}
          title={ui.chat.aboutChat}
          headerClass="h-10"
          widthPx={CARD_TAB_WIDTH.panelW}
        />
      ) : null}
    </>
  );
}
