import { CornerDownRight, Workflow, Zap } from 'lucide-react';
import type { ChatMessage, StepMessageBlock } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../lib/card-bridge.js';
import { formatDateTime } from '../lib/format.js';
import { StageChip } from '../ui/stage-chip.js';
import { JournalBlockFrame } from './journal-block-frame.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import { LinkifiedText } from './message-text.js';

/** Склонение по числу (файл/файла/файлов, сообщение/…). */
function plural(n: number, forms: readonly [string, string, string]): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

/**
 * Блок перехода в ленте чата (#380): «↪ Приостановить · В работе →
 * Приостановлена · Итог обновлён · N файлов» и подпись «кто · время» — в
 * одной тонкой строке каркаса `JournalBlockFrame` (#1446), текст причины —
 * строкой ниже. Без пузыря: это запись журнала, а не реплика
 * (задел #313 — системные строки). Виден во всех хостах единого движка.
 * Оба вида: задача (итог, #380) и письмо (#55 Р10 — цель чипом цвета
 * стадии: «Ошибочно зарегистрировано» видно издалека).
 */
export function TransitionBlock({
  message,
  mine,
  avatarSlot,
}: {
  message: ChatMessage;
  mine: boolean;
  avatarSlot: 'avatar' | 'none';
}) {
  const block = message.block;
  if (!block || block.kind === 'task_press' || block.kind === 'poll') return null;
  if (block.kind === 'step_message') {
    // Сообщение шага «Написать в чат» (#634): автор — нажавший, подпись —
    // кнопка, от которой оно пришло; текст — само сообщение.
    return (
      <div className={cn('flex w-full min-w-0 gap-2 py-0.5', mine && 'flex-row-reverse')}>
        {avatarSlot === 'avatar' ? (
          <MessageAuthorAvatar
            author={message.author}
            mine={mine}
            className="mt-auto shrink-0"
            avatarClassName="size-8"
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg border border-border bg-muted/30 px-3 py-2">
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Workflow className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            <span className="truncate">
              {`${ui.automation.steps.history.viaStep} «${block.buttonName}»`}
            </span>
            <span aria-hidden>·</span>
            <span className="shrink-0">{formatDateTime(message.createdAt)}</span>
          </p>
          <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
            <LinkifiedText text={block.text} />
          </p>
          {block.eventResult ? <StepEventResult result={block.eventResult} /> : null}
        </div>
      </div>
    );
  }
  // Служебная строка (#1446): событие, детали и подпись «кто · во сколько» — в
  // одной строке каркаса; причина (если есть) — одна строка под ней.
  return (
    <JournalBlockFrame
      message={message}
      mine={mine}
      avatarSlot={avatarSlot}
      header={
        <>
          {block.kind === 'task_action' ? (
            <Zap className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          ) : (
            <CornerDownRight className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          )}
          <span className="font-medium text-foreground">
            {block.kind === 'task_action'
              ? `${ui.chat.transitionBlock.action}: ${block.actionName}`
              : block.transitionName}
          </span>
          <span aria-hidden>·</span>
          <span>
            {block.kind === 'task_action' ? (
              block.stageName
            ) : (
              <>
                {block.fromStageName} {ui.chat.transitionBlock.arrow}
                {block.kind === 'task_transition' ? ` ${block.toStageName}` : null}
              </>
            )}
          </span>
          {block.kind === 'letter_transition' ? (
            <StageChip name={block.toStageName} color={block.toStageColor} />
          ) : null}
          {block.kind !== 'letter_transition' && block.result ? (
            <ResultLine result={block.result} />
          ) : null}
        </>
      }
    >
      {message.text ? (
        <p className="text-sm leading-snug wrap-anywhere whitespace-pre-wrap">
          {block.commentLabel ? (
            <span className="text-muted-foreground">{block.commentLabel}: </span>
          ) : null}
          <LinkifiedText text={message.text} />
        </p>
      ) : null}
    </JournalBlockFrame>
  );
}

/** Итог «записи события» (#463): задача, созданная из записи-источника,
 *  получила итог — компактная цитата под текстом шага: «Задача №N «…»»
 *  (клик — карточка задачи, как у остальных ссылок на задачи в чате), чип
 *  текущей стадии и текст итога (до 3 строк). Снимок на момент события. */
function StepEventResult({ result }: { result: NonNullable<StepMessageBlock['eventResult']> }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-background/50 px-2 py-1.5">
      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
        <button
          type="button"
          onClick={() => openCardViaBridge({ kind: 'task', id: result.taskId })}
          aria-label={ui.chat.openTask}
          title={ui.chat.openTask}
          className="max-w-full min-w-0 truncate text-left font-medium text-foreground underline-offset-2 hover:underline"
        >
          {`${ui.tasks.task} ${ui.tasks.fieldNumber}${result.number} «${result.title}»`}
        </button>
        <NodeChip tone="muted" className="max-w-full">
          <span className="truncate">{result.stageName}</span>
        </NodeChip>
      </p>
      {result.text ? (
        <p className="line-clamp-3 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {result.text}
        </p>
      ) : null}
    </div>
  );
}

function ResultLine({ result }: { result: { fileCount: number; messageCount: number } }) {
  const parts: string[] = [];
  if (result.fileCount > 0) {
    parts.push(`${result.fileCount} ${plural(result.fileCount, ui.chat.transitionBlock.files)}`);
  }
  if (result.messageCount > 0) {
    parts.push(
      `${result.messageCount} ${plural(result.messageCount, ui.chat.transitionBlock.messages)}`,
    );
  }
  if (parts.length === 0) return null;
  // Встраивается в заголовочную строку блока: отдельной строки под итог нет.
  return (
    <>
      <span aria-hidden>·</span>
      <span>
        {ui.chat.transitionBlock.resultUpdated} · {parts.join(' · ')}
      </span>
    </>
  );
}
