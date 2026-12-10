import { Clock, ExternalLink, Folder, Zap } from 'lucide-react';
import type { WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Badge } from '@nodus/ui/components/badge';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';

/**
 * Блок вех и списка ожидаемых работ в окне маршрута проекта (#38 п.12, п.17):
 * показывает переходы с автоматической вехой (`milestoneAutoApply`) или
 * списком ожидаемых работ (`milestoneWaiting`). Клик по работе открывает
 * карточку задачи в стеке.
 */
export function ProjectRouteMilestones({
  transitions,
  onCloseDialog,
}: {
  transitions: readonly WorkflowTransition[];
  onCloseDialog: () => void;
}) {
  const openCard = useOpenCard();
  const s = ui.projectScheme.scheme;

  const milestones = transitions.filter(
    (t) =>
      t.milestoneAutoApply ||
      (t.milestoneWaiting && t.milestoneWaiting.length > 0) ||
      t.blockedBy.some((b) => b.kind === 'scheme_milestone'),
  );

  if (milestones.length === 0) return null;

  return (
    <div className="flex max-h-48 flex-col gap-2 overflow-y-auto border-t border-border bg-muted/20 px-5 py-3">
      {milestones.map((tr) => {
        // Отфильтровываем защитно замаскированные записи скрытых задач, если пришли со старого кэша.
        const waiting = (tr.milestoneWaiting ?? []).filter(
          (item) => !(item.taskId === null && item.title === '—' && item.stageName === '—'),
        );
        const milestoneBlock = tr.blockedBy.find((b) => b.kind === 'scheme_milestone');
        const hiddenCount = milestoneBlock?.hiddenCount ?? 0;
        const totalWaiting = milestoneBlock?.count ?? waiting.length + hiddenCount;

        return (
          <div
            key={tr.id}
            className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-foreground">{tr.name}</span>
                {tr.milestoneAutoApply ? (
                  <Badge variant="secondary" className="h-5 gap-1 leading-none font-normal">
                    <Zap className="size-3 text-primary" strokeWidth={2} aria-hidden />
                    <span className="optical-center">{s.milestoneAutoBadge}</span>
                  </Badge>
                ) : null}
              </div>
              {totalWaiting > 0 ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Clock className="size-3 shrink-0 text-warning" strokeWidth={2} aria-hidden />
                  <span>{s.milestoneWaitingCount.replace('{count}', String(totalWaiting))}</span>
                </span>
              ) : null}
            </div>

            {waiting.length > 0 ? (
              <ul className="flex flex-col gap-1">
                {waiting.map((item, index) => (
                  <li
                    key={`${item.cardId}-${item.taskId ?? item.folderId ?? index}`}
                    className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-accent/50"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {item.taskId ? (
                        <button
                          type="button"
                          onClick={() => {
                            onCloseDialog();
                            openCard({ kind: 'task', id: item.taskId! });
                          }}
                          className="inline-flex min-w-0 cursor-pointer items-center gap-1 font-medium text-primary hover:underline"
                        >
                          <span className="truncate" title={item.title}>
                            {item.title}
                          </span>
                          <ExternalLink
                            className="size-3 shrink-0"
                            strokeWidth={1.75}
                            aria-hidden
                          />
                        </button>
                      ) : (
                        <span className="truncate font-medium text-foreground" title={item.title}>
                          {item.title}
                        </span>
                      )}
                      {item.folderName ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
                          <Folder className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                          <span>{item.folderName}</span>
                        </span>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-muted-foreground">{item.stageName}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            {hiddenCount > 0 ? (
              <p className="px-2 text-xs text-muted-foreground">
                {s.milestoneHiddenMore.replace('{count}', String(hiddenCount))}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
