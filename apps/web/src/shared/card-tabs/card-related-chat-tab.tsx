import { useEffect, useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { Spinner } from '@nodus/ui/components/spinner';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../api-client.js';
import { useTaskConversation } from '../chat/chat-queries.js';
import { ConversationPane } from '../chat/conversation-pane.js';
import type { CardTabRelatedTask } from './card-tabs-model.js';

/**
 * Вкладка «Чат связанной задачи» (#637):
 * - отображает обсуждение задачи, связанной выбранным видом связи;
 * - чтение и отправка работают по правам чата целевой задачи;
 * - если видимых связанных задач выбранного вида несколько, сверху показывается
 *   компактный переключатель `h-10` в единых токенах темы.
 */
export function CardRelatedChatTab({ tasks }: { tasks: readonly CardTabRelatedTask[] }) {
  const [selectedId, setSelectedId] = useState<string>(() => tasks[0]?.id ?? '');

  useEffect(() => {
    if (tasks.length === 0) {
      if (selectedId !== '') setSelectedId('');
      return;
    }
    if (!tasks.some((task) => task.id === selectedId)) {
      setSelectedId(tasks[0]!.id);
    }
  }, [selectedId, tasks]);

  const activeTask = tasks.find((task) => task.id === selectedId) ?? tasks[0] ?? null;
  const { data: conversation, isLoading, error } = useTaskConversation(activeTask?.id ?? '');

  if (!activeTask) {
    return (
      <div className="flex h-full items-center justify-center bg-chat-zone p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessagesSquare strokeWidth={1.75} />
            </EmptyMedia>
            <EmptyTitle>{ui.cardSourceTabs.relatedChat.noVisibleTasks}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-chat-zone">
      {tasks.length > 1 ? (
        <div
          className="flex h-10 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border bg-card px-4"
          aria-label={ui.cardSourceTabs.relatedChat.selectTask}
        >
          {tasks.map((task) => {
            const active = task.id === activeTask.id;
            return (
              <button
                key={task.id}
                type="button"
                onClick={() => setSelectedId(task.id)}
                className={cn(
                  'inline-flex h-7 max-w-60 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors',
                  active
                    ? 'bg-accent font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
                title={`#${task.number} ${task.title}`}
              >
                <span className="shrink-0 font-mono text-label-sm leading-none pt-px tabular-nums">
                  #{task.number}
                </span>
                <span className="min-w-0 truncate leading-none pt-px">{task.title}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="min-h-0 flex-1">
        {isLoading ? (
          <div className="grid h-full place-items-center p-6">
            <Spinner className="size-5" />
          </div>
        ) : error || !conversation ? (
          <div className="flex h-full items-center justify-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MessagesSquare strokeWidth={1.75} />
                </EmptyMedia>
                <EmptyTitle>
                  {error instanceof ApiError && error.status === 404
                    ? ui.tasks.discussionMembersOnly
                    : ui.common.loadError}
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <ConversationPane
            conversationId={conversation.id}
            conversation={conversation}
            composerPlaceholder={ui.tasks.addComment}
            emptyLabel={ui.tasks.discussionEmpty}
            composerClassName="flex min-h-16 flex-col justify-end"
          />
        )}
      </div>
    </div>
  );
}
