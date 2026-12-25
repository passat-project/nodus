import { ArrowLeft, ArrowRight, FileText, Link2, ListTodo } from 'lucide-react';
import { ui, type LetterAssignment, type LetterDetail, type TaskListItem } from '@nodus/contracts';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { isTempTaskId } from '../api/task-subtask-optimistic.js';
import { openCardViaBridge } from '../lib/card-bridge.js';
import type { CardTabRelatedTask } from './card-tabs-model.js';

/** Пропсы вкладки «Связанные записи» для задачи или письма (#637). */
export type CardRelatedRecordsTabProps =
  | {
      hostKind: 'task';
      relations: readonly CardTabRelatedTask[];
      subtasks: readonly TaskListItem[];
    }
  | {
      hostKind: 'letter';
      letter: LetterDetail;
      assignments: readonly LetterAssignment[];
    };

/**
 * Вкладка «Связанные записи» (#637):
 * - для задачи показывает связанные задачи (с видом связи и направлением) и подзадачи;
 * - для письма показывает поручения по письму и связанные письма (ответ на, ответы, приложенные);
 * - клик по строке открывает соответствующую карточку через `openCardViaBridge`.
 */
export function CardRelatedRecordsTab(props: CardRelatedRecordsTabProps) {
  if (props.hostKind === 'task') {
    const empty = props.relations.length === 0 && props.subtasks.length === 0;
    if (empty) {
      return (
        <div className="flex h-full items-center justify-center bg-card p-6">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Link2 strokeWidth={1.75} />
              </EmptyMedia>
              <EmptyTitle>{ui.cardSourceTabs.relatedRecords.emptyTask}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </div>
      );
    }

    return (
      <div className="h-full overflow-y-auto overflow-x-hidden bg-card px-6 py-5 max-md:px-4 max-md:py-3">
        <div className="flex min-w-0 flex-col gap-6">
          {props.relations.length > 0 ? (
            <section className="flex min-w-0 flex-col gap-2">
              <NodeLabel label={ui.cardSourceTabs.relatedRecords.relationsGroup} />
              <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-xl border border-border bg-background">
                {props.relations.map((item) => (
                  <button
                    key={`${item.direction}-${item.relationKind}-${item.id}`}
                    type="button"
                    onClick={(event) =>
                      openCardViaBridge(
                        { kind: 'task', id: item.id },
                        event.currentTarget.getBoundingClientRect(),
                      )
                    }
                    className="flex min-w-0 items-center gap-3 px-3.5 py-2.5 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-accent/50 active:bg-accent max-md:min-h-12"
                  >
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground"
                      title={
                        item.direction === 'outgoing'
                          ? ui.cardSourceTabs.relatedRecords.directionOut
                          : ui.cardSourceTabs.relatedRecords.directionIn
                      }
                    >
                      {item.direction === 'outgoing' ? (
                        <ArrowRight className="size-3 shrink-0" strokeWidth={1.75} />
                      ) : (
                        <ArrowLeft className="size-3 shrink-0" strokeWidth={1.75} />
                      )}
                      <span className="leading-none pt-px">
                        {ui.cardSourceTabs.relationKinds[item.relationKind]}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-label-sm leading-none pt-px text-muted-foreground tabular-nums">
                      #{item.number}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                      {item.title}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {props.subtasks.length > 0 ? (
            <section className="flex min-w-0 flex-col gap-2">
              <NodeLabel label={ui.cardSourceTabs.relatedRecords.subtasksGroup} />
              <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-xl border border-border bg-background">
                {props.subtasks.map((subtask) => {
                  const pending = isTempTaskId(subtask.id);
                  return (
                    <button
                      key={subtask.id}
                      type="button"
                      disabled={pending}
                      onClick={(event) =>
                        openCardViaBridge(
                          { kind: 'task', id: subtask.id },
                          event.currentTarget.getBoundingClientRect(),
                        )
                      }
                      className={cn(
                        'flex min-w-0 items-center gap-3 px-3.5 py-2.5 text-left transition-colors first:rounded-t-xl last:rounded-b-xl max-md:min-h-12',
                        pending
                          ? 'cursor-default opacity-70'
                          : 'hover:bg-accent/50 active:bg-accent',
                      )}
                    >
                      <ListTodo
                        className="size-3.5 shrink-0 text-muted-foreground"
                        strokeWidth={1.75}
                      />
                      <span className="shrink-0 font-mono text-label-sm leading-none pt-px text-muted-foreground tabular-nums">
                        {pending ? '…' : `#${subtask.number}`}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                        {subtask.title}
                      </span>
                      {subtask.stage.name ? (
                        <span className="shrink-0 rounded-md bg-muted px-2 py-1 text-xs leading-none pt-px text-muted-foreground">
                          {subtask.stage.name}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    );
  }

  const { letter, assignments } = props;
  const linkedLetters: {
    id: string;
    tag: string;
    number: string | null;
    subject: string;
    clickable: boolean;
  }[] = [
    ...(letter.replyTo
      ? [
          {
            id: letter.replyTo.id,
            tag: ui.cardSourceTabs.relatedRecords.replyToLabel,
            number: letter.replyTo.regNumber,
            subject: letter.replyTo.subject ?? '',
            clickable: true,
          },
        ]
      : []),
    ...(letter.replies ?? []).map((reply) => ({
      id: reply.id,
      tag: ui.cardSourceTabs.relatedRecords.replyLabel,
      number: reply.regNumber,
      subject: reply.subject ?? '',
      clickable: true,
    })),
    ...letter.attachedRefs.map((ref) => ({
      id: ref.id,
      tag: ui.cardSourceTabs.relatedRecords.attachedLabel,
      number: ref.number,
      subject: ref.counterparty.name,
      clickable: false,
    })),
  ];

  if (assignments.length === 0 && linkedLetters.length === 0) {
    return (
      <div className="flex h-full items-center justify-center bg-card p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Link2 strokeWidth={1.75} />
            </EmptyMedia>
            <EmptyTitle>{ui.cardSourceTabs.relatedRecords.emptyLetter}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-card px-6 py-5">
      <div className="flex min-w-0 flex-col gap-6">
        {assignments.length > 0 ? (
          <section className="flex min-w-0 flex-col gap-2">
            <NodeLabel label={ui.cardSourceTabs.relatedRecords.assignmentsGroup} />
            <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-xl border border-border bg-background">
              {assignments.map((item) => (
                <button
                  key={item.taskId}
                  type="button"
                  onClick={(event) =>
                    openCardViaBridge(
                      { kind: 'task', id: item.taskId },
                      event.currentTarget.getBoundingClientRect(),
                    )
                  }
                  className="flex min-w-0 items-center gap-3 px-3.5 py-2.5 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-accent/50"
                >
                  <ListTodo
                    className="size-3.5 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                  />
                  <span className="shrink-0 font-mono text-label-sm leading-none pt-px text-muted-foreground tabular-nums">
                    #{item.number}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {item.title}
                  </span>
                  {item.stage.name ? (
                    <span className="shrink-0 rounded-md bg-muted px-2 py-1 text-xs leading-none pt-px text-muted-foreground">
                      {item.stage.name}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {linkedLetters.length > 0 ? (
          <section className="flex min-w-0 flex-col gap-2">
            <NodeLabel label={ui.cardSourceTabs.relatedRecords.lettersGroup} />
            <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-xl border border-border bg-background">
              {linkedLetters.map((item) =>
                item.clickable ? (
                  <button
                    key={`${item.tag}-${item.id}`}
                    type="button"
                    onClick={(event) =>
                      openCardViaBridge(
                        { kind: 'letter', id: item.id },
                        event.currentTarget.getBoundingClientRect(),
                      )
                    }
                    className="flex min-w-0 items-center gap-3 px-3.5 py-2.5 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-accent/50 active:bg-accent max-md:min-h-12"
                  >
                    <FileText
                      className="size-3.5 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                    <span className="shrink-0 rounded-md bg-muted px-2 py-1 text-xs leading-none pt-px text-muted-foreground">
                      {item.tag}
                    </span>
                    {item.number ? (
                      <span className="shrink-0 font-mono text-label-sm leading-none pt-px text-muted-foreground tabular-nums">
                        {item.number}
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                      {item.subject}
                    </span>
                  </button>
                ) : (
                  <div
                    key={`${item.tag}-${item.id}`}
                    className="flex min-w-0 items-center gap-3 px-3.5 py-2.5 text-left"
                  >
                    <FileText
                      className="size-3.5 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                    <span className="shrink-0 rounded-md bg-muted px-2 py-1 text-xs leading-none pt-px text-muted-foreground">
                      {item.tag}
                    </span>
                    {item.number ? (
                      <span className="shrink-0 font-mono text-label-sm leading-none pt-px text-muted-foreground tabular-nums">
                        {item.number}
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                      {item.subject}
                    </span>
                  </div>
                ),
              )}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
