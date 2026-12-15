import { systemBlockSchema, type SystemBlock } from '@nodus/contracts';

import { truncateInline } from './system-field-labels.helper.js';

/** Безопасно подрезает опциональную строку под верхний лимит схемы `systemBlockSchema`. */
function capOpt(value: string | null | undefined, max: number): string | null | undefined {
  if (value === undefined || value === null) return value;
  const trimmed = truncateInline(value, max);
  return trimmed || undefined;
}

/** Безопасно подрезает непустую опциональную строку (при пустоте возвращает `undefined`). */
function capNonEmpty(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = truncateInline(value, max);
  return trimmed || undefined;
}

/**
 * Нормализует строковые поля `SystemBlock` под лимиты `systemBlockSchema` перед
 * записью в `messages.payload` (#733): пользовательский ввод (`comment`, `lockReason`,
 * `title`, названия кнопок/стадий/полей) не может превысить ограничения схемы и
 * привести к отбрасыванию блока (`block = null`) на чтении в `MessageDtoMapper`.
 */
export function sanitizeSystemBlock(block: SystemBlock): SystemBlock {
  const sanitized: SystemBlock = {
    ...block,
    ...(block.userNames !== undefined
      ? {
          userNames: block.userNames
            .slice(0, 10)
            .map((n) => truncateInline(n, 120))
            .filter(Boolean),
        }
      : {}),
    ...(block.userName !== undefined ? { userName: capNonEmpty(block.userName, 120) } : {}),
    ...(block.roleLabel !== undefined ? { roleLabel: capOpt(block.roleLabel, 60) } : {}),
    ...(block.title !== undefined ? { title: capNonEmpty(block.title, 160) } : {}),
    ...(block.previousTitle !== undefined
      ? { previousTitle: capOpt(block.previousTitle, 160) }
      : {}),
    ...(block.excerpt !== undefined ? { excerpt: capOpt(block.excerpt, 160) } : {}),
    ...(block.transitionName !== undefined
      ? { transitionName: capOpt(block.transitionName, 60) }
      : {}),
    ...(block.actionName !== undefined ? { actionName: capNonEmpty(block.actionName, 60) } : {}),
    ...(block.fromStageName !== undefined
      ? { fromStageName: capOpt(block.fromStageName, 60) }
      : {}),
    ...(block.toStageName !== undefined ? { toStageName: capNonEmpty(block.toStageName, 60) } : {}),
    ...(block.stageName !== undefined ? { stageName: capOpt(block.stageName, 60) } : {}),
    ...(block.comment !== undefined ? { comment: capOpt(block.comment, 500) } : {}),
    ...(block.lockReason !== undefined ? { lockReason: capOpt(block.lockReason, 500) } : {}),
    ...(block.fromName !== undefined ? { fromName: capOpt(block.fromName, 120) } : {}),
    ...(block.toName !== undefined ? { toName: capNonEmpty(block.toName, 120) } : {}),
    ...(block.regNumber !== undefined ? { regNumber: capOpt(block.regNumber, 80) } : {}),
    ...(block.items !== undefined
      ? {
          items: block.items.slice(0, 20).map((item) => ({
            ...item,
            label: truncateInline(item.label, 80) || 'Поле',
            ...(item.from !== undefined ? { from: capOpt(item.from, 120) } : {}),
            ...(item.to !== undefined ? { to: capOpt(item.to, 120) } : {}),
          })),
        }
      : {}),
    ...(block.files !== undefined
      ? {
          // В БД храним только метаданные файла (без подписанных URL — они строятся на чтении, #495 Р4).
          files: block.files.slice(0, 20).map((file) => ({
            fileId: file.fileId,
            name: truncateInline(file.name, 200) || 'Файл',
            ...(file.mime !== undefined ? { mime: capNonEmpty(file.mime, 128) } : {}),
            ...(file.size !== undefined ? { size: Math.max(0, Math.trunc(file.size)) } : {}),
          })),
        }
      : {}),
  };
  const parsed = systemBlockSchema.safeParse(sanitized);
  return parsed.success ? parsed.data : { kind: 'system', event: 'legacy' };
}
