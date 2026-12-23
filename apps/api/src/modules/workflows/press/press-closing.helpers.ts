import { pressEntryResultSchema, type TransitionFormInput } from '@nodus/contracts';

import type { DomainException } from '../../../core/errors/domain-exception.js';
import { parseForm, windowOf } from '../workflow/transition-form.js';

/** Форма закрывающего перехода при достижении кворума снятием участника. */
export interface PressClosingForm {
  result?: NonNullable<TransitionFormInput['result']>;
  comment?: string;
  confirmActor?: NonNullable<TransitionFormInput['confirmActor']>;
}

/**
 * Собирает закрывающую форму автоперехода по последней сданной отметке с учётом
 * реально настроенных разделов окна (`round.form`):
 * - `result` включается ТОЛЬКО при наличии секции `result`/`result_files`/`result_messages`
 *   и непустом содержимом (исключает 422 `unexpected: ['result']`);
 * - `comment` и `confirmActor` включаются только при наличии соответствующих секций.
 */
export function buildPressClosingForm(
  roundFormRaw: unknown,
  lastPressed: { result?: unknown; input?: unknown } | undefined,
): PressClosingForm {
  if (!lastPressed) return {};
  const form = parseForm(roundFormRaw);
  const { sections } = windowOf(form, { validators: [] });
  const hasResult = sections.some(
    (s) => s.kind === 'result' || s.kind === 'result_files' || s.kind === 'result_messages',
  );
  const hasComment = sections.some((s) => s.kind === 'comment');
  const hasConfirmActor = sections.some((s) => s.kind === 'confirm_actor');

  const closing: PressClosingForm = {};
  if (hasResult && lastPressed.result) {
    const parsed = pressEntryResultSchema.safeParse(lastPressed.result);
    if (parsed.success) {
      const { text, messageIds, attachmentIds } = parsed.data;
      if (text.trim().length > 0 || messageIds.length > 0 || attachmentIds.length > 0) {
        closing.result = { text, messageIds, attachmentIds };
      }
    }
  }
  const input = lastPressed.input as {
    comment?: string;
    confirmActor?: { method: 'paper' | 'esign'; actorUserId?: string };
  } | null;
  if (hasComment) {
    const comment = input?.comment?.trim();
    if (comment) closing.comment = comment;
  }
  if (hasConfirmActor && input?.confirmActor) {
    closing.confirmActor = input.confirmActor;
  }
  return closing;
}

/** Преобразует причины блокировки доменного исключения в локализованные подписи гейтов. */
export function gateReasonsOf(
  error: DomainException,
  labels: Readonly<Record<string, string>>,
): string[] {
  const details = error.details?.reasons;
  if (!Array.isArray(details) || details.length === 0) return [error.message];
  return details.map((reason) => {
    const kind =
      reason && typeof reason === 'object' && 'kind' in reason
        ? String((reason as { kind: unknown }).kind)
        : '';
    return labels[kind] ?? error.message;
  });
}
