import { CornerDownRight, Workflow, Zap } from 'lucide-react';
import {
  CHAT_SYSTEM_AUTHOR_ID,
  ui,
  type ChatMessage,
  type StepMessageBlock,
} from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';

import { openCardViaBridge } from '../lib/card-bridge.js';
import { StageChip } from '../ui/stage-chip.js';
import { JournalBlockFrame } from './journal-block-frame.js';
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
 * Блок перехода в ленте чата (#380, #733): «↪ Имя Фамилия · Приостановить ·
 * В работе → Приостановлена · Итог обновлён · N файлов» в тонком каркасе
 * `JournalBlockFrame` без аватара на всю ширину ленты, со временем справа
 * и текстом причины с зазором `gap-1`. Без пузыря: это запись журнала,
 * а не реплика. Виден во всех хостах единого движка. Оба вида: задача
 * (итог, #380) и письмо (#55 Р10 — цель чипом цвета стадии).
 */
export function TransitionBlock({
  message,
  showDate = false,
}: {
  message: ChatMessage;
  /** Показывать короткую дату рядом со временем (внутри многодневной пачки). */
  showDate?: boolean;
}) {
  const block = message.block;
  if (!block || block.kind === 'task_press' || block.kind === 'poll' || block.kind === 'system') {
    return null;
  }
  if (block.kind === 'step_message') {
    // Сообщение шага «Написать в чат» (#634, #1966): единый компактный каркас
    // `JournalBlockFrame` без аватара — заголовок различает правило и шаг кнопки,
    // а при системном авторе правила (`CHAT_SYSTEM_AUTHOR_ID`) не дописывает имя.
    const sourceLabel =
      block.source === 'rule'
        ? ui.automation.steps.history.viaRule
        : ui.automation.steps.history.viaStep;
    return (
      <JournalBlockFrame
        message={message}
        icon={<Workflow className="size-[0.7rem] shrink-0" strokeWidth={1.75} aria-hidden />}
        systemActor={message.author.id === CHAT_SYSTEM_AUTHOR_ID}
        showDate={showDate}
        header={<span>{`${sourceLabel} «${block.buttonName}»`}</span>}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm leading-snug wrap-anywhere whitespace-pre-wrap">
            <LinkifiedText text={block.text} />
          </p>
          {block.eventResult ? <StepEventResult result={block.eventResult} /> : null}
        </div>
      </JournalBlockFrame>
    );
  }
  // Служебная строка (#1446, #733): заголовок течёт единым inline-потоком и
  // компактно переносится в узком чате; время — справа внизу, как в пузырях.
  return (
    <JournalBlockFrame
      message={message}
      icon={
        block.kind === 'task_action' ? (
          <Zap className="size-[0.7rem] shrink-0" strokeWidth={1.75} aria-hidden />
        ) : (
          <CornerDownRight className="size-[0.7rem] shrink-0" strokeWidth={1.75} aria-hidden />
        )
      }
      showDate={showDate}
      header={
        <>
          <span className="font-medium text-foreground">
            {block.kind === 'task_action'
              ? `${ui.chat.transitionBlock.action}: ${block.actionName}`
              : block.transitionName}
          </span>
          <span aria-hidden> · </span>
          <span>
            {block.kind === 'task_action' ? (
              block.stageName
            ) : (
              <>
                {block.fromStageName} {ui.chat.transitionBlock.arrow}
                {block.kind === 'task_transition' ? ` ${block.toStageName}` : ' '}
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
      <span aria-hidden> · </span>
      <span>
        {ui.chat.transitionBlock.resultUpdated} · {parts.join(' · ')}
      </span>
    </>
  );
}
