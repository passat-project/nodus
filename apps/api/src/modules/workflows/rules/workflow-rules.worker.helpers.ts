import { ErrorCode, type WorkflowRuleRunReason } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';

/**
 * Причина отказа в журнале: отказ шага — его детали (номер шага и причина),
 * отказ домена — наша формулировка (настройщику её можно показать), прочие
 * ошибки — нейтральный текст: подробности исключения (SQL, пути, тексты
 * драйверов) остаются только в логе воркера.
 */
export function failureReasonOf(error: unknown): WorkflowRuleRunReason {
  if (error instanceof DomainException) {
    if (error.code === ErrorCode.WORKFLOW_STEP_FAILED) {
      return { kind: 'step', details: error.details ?? {} };
    }
    return { kind: 'error', message: error.message.slice(0, 500) };
  }
  return { kind: 'error', message: 'internal error' };
}

/**
 * Глубина цепочки правил события (#448): изменение сделано правилом или
 * шагом кнопки цели, вызванной правилом через `runTargetSteps: true` —
 * учитываем числовой `chain` любого `via` (защита от бесконечного цикла);
 * обычное нажатие кнопки человеком `chain` не несёт (возвращает 0).
 */
export function eventChainOf(payload: Record<string, unknown>): number {
  const via = payload['via'];
  if (typeof via !== 'object' || via === null) return 0;
  const mark = via as { kind?: unknown; chain?: unknown };
  if (typeof mark.chain === 'number') return mark.chain;
  return mark.kind === 'rule' ? 1 : 0;
}
