import { ChevronRight, Plus } from 'lucide-react';
import { ui, type TaskDetail } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import { plural } from '../../../shared/lib/format.js';
import { useDeleteTaskResult } from '../api/task-results-api.js';
import { TaskResultCardItem } from './result-panel/task-result-card-item.js';
import { useTaskResultPanel } from './result-panel/task-result-panel-context.js';

/**
 * Секция «Итог» в верхней части карточки задачи — сразу под блоком ключевых полей (#1848):
 * - показывает только ПОСЛЕДНИЙ (актуальный) итог с датой/временем, автором, форматированным текстом,
 *   кликабельными файлами с превью/размером и меню «…» (редактировать/удалить);
 * - под ним — строки «Показать ещё N результатов >» (по счётчику `task.resultsCount` без лишнего запроса)
 *   и «Добавить ещё результат +» (или «Добавить результат +», если итогов ещё нет);
 * - оба действия открывают парящую панель поверх левой колонки, оставляя чат справа открытым.
 */
export function TaskResultSection({
  task,
  onOpenChat,
}: {
  task: TaskDetail;
  onOpenChat?: () => void;
}) {
  const { data: conversation } = useTaskConversation(task.id);
  const resultPanel = useTaskResultPanel();
  const remove = useDeleteTaskResult(task.id);
  const result = task.result;
  const canWrite = task.access.canCheck;
  const totalCount = task.resultsCount ?? (result ? 1 : 0);
  const moreCount = Math.max(0, totalCount - 1);

  return (
    <section data-slot="task-result-section" className="mt-6">
      <div className="flex h-7 items-center gap-3">
        <NodeLabel label={ui.tasks.result} />
      </div>

      {result ? (
        <div className="mt-2 flex flex-col gap-1.5">
          <TaskResultCardItem
            result={result}
            conversationId={conversation?.id ?? null}
            highlighted
            onOpenChat={onOpenChat}
            onEdit={(item, trigger) => resultPanel?.openEdit(item, trigger)}
            onDelete={(id) => remove.mutate(id)}
            isDeleting={remove.isPending}
          />

          <div className="flex flex-col gap-0.5 pt-0.5">
            {moreCount > 0 ? (
              <button
                type="button"
                data-testid="task-result-show-all"
                onClick={(event) => resultPanel?.openList(event.currentTarget)}
                className="-mx-1.5 flex w-fit cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-left text-sm font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
              >
                <span>
                  {ui.tasks.resultShowMorePrefix} {moreCount}{' '}
                  {plural(moreCount, ui.tasks.resultCountForms)}
                </span>
                <ChevronRight
                  className="size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              </button>
            ) : null}

            {canWrite ? (
              <button
                type="button"
                data-testid="task-result-add-more"
                onClick={(event) => resultPanel?.openCreate(event.currentTarget)}
                className="-mx-1.5 flex w-fit cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <Plus className="size-4 shrink-0" strokeWidth={1.75} />
                <span>{ui.tasks.resultAddMore}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : canWrite ? (
        <button
          type="button"
          data-testid="task-result-add"
          onClick={(event) => resultPanel?.openCreate(event.currentTarget)}
          className="-mx-1.5 mt-1 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Plus className="size-4 shrink-0" strokeWidth={1.75} />
          <span>{ui.tasks.resultAdd}</span>
          <span className="hidden text-xs text-muted-foreground/80 @min-[40rem]:inline">
            — {ui.tasks.resultEmpty}
          </span>
        </button>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">{ui.common.notSet}</p>
      )}
    </section>
  );
}
