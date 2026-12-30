import type { PointerEvent } from 'react';
import { ArrowLeft, MessageSquare, Settings2, X } from 'lucide-react';
import {
  ui,
  type CustomFieldDefinition,
  type FolderIndicatorDef,
  type NodeKind,
  type ProjectNode,
  type ProjectNodeSummaryItem,
  type UnreadBuckets,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge } from '../../../../shared/chat/priority-count-badge.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { FolderIndicatorCell } from '../../../../shared/views/folder-indicator-cell.js';

/** Вертикальная ручка изменения ширины правой панели «Свойства папки» (#2068). */
export function NodePropertiesResizeHandle({
  onPointerDown,
}: {
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ui.common.resizePanel}
      title={ui.common.resizePanel}
      onPointerDown={onPointerDown}
      className="group absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize touch-none"
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-0 w-0.5 bg-transparent transition-colors group-hover:bg-primary/40"
      />
    </div>
  );
}

/**
 * Шапка правой панели «Свойства папки» (`h-14`, мобильный возврат + плитка вида + заголовок
 * «Свойства папки» + код + `X`). Имя папки в шапке не дублируется — оно выделено в дереве
 * и сразу идёт первым полем «Название папки» ниже (фидбек владельца #2068).
 */
export function NodePropertiesHeader({
  shownNode,
  kind,
  isMobile,
  onClose,
}: {
  shownNode: ProjectNode | null;
  kind: NodeKind | undefined;
  isMobile: boolean;
  onClose: () => void;
}) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
      {isMobile ? (
        <Button
          variant="ghost"
          size="icon"
          className="-ml-1 size-11 shrink-0 text-muted-foreground"
          aria-label={ui.common.close}
          onClick={onClose}
        >
          <ArrowLeft className="size-5" />
        </Button>
      ) : null}
      {kind ? <NodeKindTile icon={kind.icon} color={kind.color} /> : null}
      <span className="min-w-0 flex-1 truncate text-sm font-medium">
        {shownNode ? ui.structure.propertiesTitle : ui.structure.propertiesEmpty}
      </span>
      {shownNode?.code && shownNode.code !== shownNode.name ? (
        <span className="shrink-0 font-mono text-xs text-muted-foreground">{shownNode.code}</span>
      ) : null}
      {!isMobile ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground"
          aria-label={ui.common.close}
          onClick={onClose}
        >
          <X className="size-4" />
        </Button>
      ) : null}
    </div>
  );
}

/** Есть ли у папки видимые непрочитанные (срочные/важные/обычные; тихая точка `quiet` не рисуется, #2068). */
function hasPriorityUnread(unread: UnreadBuckets | null | undefined): boolean {
  if (!unread) return false;
  return unread.urgent > 0 || unread.important > 0 || unread.normal > 0;
}

/**
 * Быстрые кнопки на строке папки в «Структуре» (#2068):
 * 1) Значок облачка чата папки: при непрочитанных — с бейджем по приоритету (`PriorityCountBadge`
 *    без тихой точки), без общего счётчика прочитанных сообщений; у пустой папки — при наведении.
 * 2) Значок свойств папки (открывает правую панель с описанием и атрибутами на ховере).
 */
export function NodeRowQuickActions({
  chatSummary,
  canOpenChat = false,
  onOpenChat,
  onOpenProperties,
}: {
  chatSummary?: ProjectNodeSummaryItem;
  canOpenChat?: boolean;
  onOpenChat?: () => void;
  onOpenProperties?: () => void;
}) {
  const hasUnread = hasPriorityUnread(chatSummary?.unread);
  const hasMessages = Boolean(chatSummary && chatSummary.messageCount > 0);

  return (
    <>
      {canOpenChat && onOpenChat ? (
        <button
          type="button"
          title={ui.structure.openChat}
          aria-label={ui.structure.openChat}
          onClick={(e) => {
            e.stopPropagation();
            onOpenChat();
          }}
          className={cn(
            'inline-flex h-6 shrink-0 items-center gap-1 rounded px-1 text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            hasUnread
              ? 'opacity-100'
              : hasMessages
                ? 'opacity-65 group-hover/row:opacity-100'
                : 'opacity-0 group-hover/row:opacity-100',
          )}
        >
          <MessageSquare className="size-3 shrink-0" strokeWidth={1.75} />
          {hasUnread && chatSummary ? (
            <PriorityCountBadge unread={chatSummary.unread} size="xs" showQuietDot={false} />
          ) : null}
        </button>
      ) : null}
      {onOpenProperties ? (
        <button
          type="button"
          title={ui.structure.propertiesTitle}
          aria-label={ui.structure.propertiesTitle}
          onClick={(e) => {
            e.stopPropagation();
            onOpenProperties();
          }}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Settings2 className="size-3" strokeWidth={1.75} />
        </button>
      ) : null}
    </>
  );
}

/** Секция показателей папки в правой панели «Свойства папки». */
export function NodeIndicatorsSection({
  shownNode,
  indicators,
  indicatorFieldById,
  onOpenTask,
}: {
  shownNode: ProjectNode;
  indicators: readonly FolderIndicatorDef[];
  indicatorFieldById: ReadonlyMap<string, CustomFieldDefinition>;
  onOpenTask?: (taskId: string) => void;
}) {
  if (indicators.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <NodeLabel label={ui.nodeKinds.indicators.sectionTitle} />
      <div className="flex flex-col gap-2">
        {indicators.map((ind) => (
          <div
            key={ind.id}
            className="flex flex-col gap-1 rounded-lg border border-border/70 bg-background/60 px-2.5 py-2"
          >
            <span className="text-xs text-muted-foreground">{ind.name}</span>
            <FolderIndicatorCell
              value={shownNode.indicatorValues?.[ind.id]}
              def={ind}
              fieldDef={
                ind.kind === 'pointer' && ind.source.extract.kind === 'field'
                  ? indicatorFieldById.get(ind.source.extract.fieldId)
                  : undefined
              }
              variant="panel"
              onOpenTask={onOpenTask}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

/** Кнопка перехода в чат папки внутри правой панели «Свойства папки» (#2068). */
export function FolderChatPanelButton({
  chatSummary,
  onClick,
}: {
  chatSummary?: ProjectNodeSummaryItem;
  onClick: () => void;
}) {
  const hasUnread = hasPriorityUnread(chatSummary?.unread);
  return (
    <Button
      type="button"
      variant="ghost"
      size="default"
      className="h-8 w-full justify-start gap-2 px-2 text-sm font-normal text-foreground"
      onClick={onClick}
    >
      <MessageSquare className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      <span className="truncate">{ui.structure.folderChat}</span>
      {hasUnread && chatSummary ? (
        <span className="ml-auto shrink-0">
          <PriorityCountBadge unread={chatSummary.unread} size="xs" showQuietDot={false} />
        </span>
      ) : null}
    </Button>
  );
}
