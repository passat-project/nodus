import { Megaphone, MessageSquare } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Пустое состояние «Ленты» проекта и виртуального пространства «Без проекта» (#456, #1613).
 */
export function ProjectFeedEmpty({
  isVirtual,
  showWallpaper,
  onSwitchTab,
}: {
  isVirtual: boolean;
  showWallpaper: boolean;
  onSwitchTab: (tab: 'channel' | 'general') => void;
}) {
  return (
    <div
      className={cn(
        'flex h-full items-center justify-center p-6',
        showWallpaper && 'bg-chat-zone chat-wallpaper',
      )}
    >
      <Empty>
        <EmptyTitle>
          {isVirtual
            ? ui.chat.projectSpace.noProjectFeedEmptyTitle
            : ui.chat.projectSpace.feedEmptyTitle}
        </EmptyTitle>
        <EmptyDescription>
          {isVirtual
            ? ui.chat.projectSpace.noProjectFeedEmptyHint
            : ui.chat.projectSpace.feedEmptyHint}
        </EmptyDescription>
        {!isVirtual ? (
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={() => onSwitchTab('general')}
            >
              <MessageSquare className="size-4" strokeWidth={1.75} />
              {ui.chat.projectSpace.feedOpenGeneral}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => onSwitchTab('channel')}>
              <Megaphone className="size-4" strokeWidth={1.75} />
              {ui.chat.projectSpace.feedOpenChannel}
            </Button>
          </div>
        ) : null}
      </Empty>
    </div>
  );
}

/** Пустая заглушка вкладки пространства проекта (нет канала или общего чата). */
export function ProjectSpaceEmpty({ title }: { title: string }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <Empty>
        <EmptyTitle>{title}</EmptyTitle>
      </Empty>
    </div>
  );
}
