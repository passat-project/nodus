/**
 * Валидация и форматирование локального штампа `nodus-gate-stamp.json` (#1401, #1884).
 * Штамп записывает `pnpm gate:verify` после коммита, а `code-reviewer` сверяет за 1 сек.
 */

/** Версия схемы штампа `nodus-gate-stamp.json`. */
export const GATE_STAMP_VERSION = 2;

/** Проверяет, валиден ли сохранённый штамп для текущего коммита, базы и плана проверок. */
export function validateGateStamp(stamp, { headSha, treeSha, isClean, expectedPlan }) {
  const errors = [];
  if (!stamp || typeof stamp !== 'object') {
    return {
      valid: false,
      errors: ['Штамп проверок не найден — выполни `pnpm gate:verify` после коммита.'],
    };
  }
  if (stamp.version !== GATE_STAMP_VERSION) {
    errors.push(`Устаревшая версия штампа (${stamp.version}), ожидается ${GATE_STAMP_VERSION}.`);
  }
  if (!isClean) {
    errors.push('В рабочем дереве есть незакоммиченные изменения поверх проверенного коммита.');
  }
  if (stamp.commitSha !== headSha || stamp.treeSha !== treeSha) {
    errors.push(
      `Штамп относится к другому коммиту (${String(stamp.commitSha).slice(0, 9)}), текущий HEAD: ${String(headSha).slice(0, 9)}.`,
    );
  }
  if (stamp.baseRef !== expectedPlan.base) {
    errors.push(`Штамп собран для базы "${stamp.baseRef}", ожидается "${expectedPlan.base}".`);
  }
  if (expectedPlan.mode === 'full' && stamp.mode !== 'full') {
    errors.push(`Ожидается полный штамп ("full"), но записан "${stamp.mode}".`);
  }
  if (!stamp.allPassed) {
    errors.push('В штампе зафиксированы проваленные проверки (`allPassed !== true`).');
  }

  const stampChecks = new Map((stamp.checks ?? []).map((c) => [c.id, c]));
  for (const step of expectedPlan.steps) {
    const check = stampChecks.get(step.id);
    if (!check) {
      errors.push(`В штампе отсутствует обязательная проверка: ${step.id}.`);
    } else if (
      check.status !== 'pass' &&
      !(check.status === 'skip' && check.skipReason === 'live-stack-active')
    ) {
      errors.push(`Проверка ${step.id} в штампе имеет статус "${check.status}".`);
    } else if (stamp.mode !== 'full' && check.label !== step.label) {
      errors.push(
        `Охват проверки ${step.id} в штампе ("${check.label}") не совпадает с текущим планом ("${step.label}").`,
      );
    }
  }

  return { valid: errors.length === 0, errors };
}

/** Форматирует валидный штамп в готовую Markdown-таблицу для вердикта `code-reviewer`. */
export function formatStampMarkdown(stamp) {
  const lines = [
    `Штамп \`pnpm gate:verify\` валиден: commit \`${String(stamp.commitSha).slice(0, 9)}\` (${stamp.mode}, ${stamp.createdAt})`,
    '',
    '| Проверка | Статус | Время | Комментарий |',
    '|---|---|---|---|',
  ];
  const skipped = [];
  for (const c of stamp.checks ?? []) {
    const statusLabel = c.status === 'pass' ? 'PASS' : c.status === 'skip' ? 'SKIP' : 'FAIL';
    const sec = typeof c.durationSec === 'number' ? `${c.durationSec.toFixed(1)}s` : '—';
    lines.push(`| \`${c.label}\` | ${statusLabel} | ${sec} | ${c.note || ''} |`);
    if (c.status === 'skip') skipped.push(`${c.id} (${c.note || c.skipReason})`);
  }
  lines.push(
    '',
    skipped.length > 0 ? `Не прогнано: ${skipped.join('; ')}.` : 'Не прогнано: ничего.',
  );
  return lines.join('\n');
}
