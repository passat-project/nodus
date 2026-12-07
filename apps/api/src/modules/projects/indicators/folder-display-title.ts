import {
  customFieldIdOfKey,
  indicatorIdOfKey,
  type CustomFieldValues,
  type FolderIndicatorValue,
  type FolderIndicatorValues,
} from '@nodus/contracts';

/**
 * Универсальный рендер отображаемой подписи папки по шаблону вида (`NodeKind.titleFormula`, #557).
 * Поддерживает:
 * - `{name}` — собственное имя папки;
 * - `{code}` — шифр/код папки;
 * - `{cf.<uuid>}` — значение атрибута папки;
 * - `{ind.<uuid>}` / `{ind.<uuid>.stageName|taskTitle|rowNumber}` — значение показателя папки;
 * - опциональные блоки `[...]` — если любая подстановка `{...}` внутри блока пуста,
 *   весь блок `[...]` опускается (например, `{name}[ · Изм. {ind.<id>}]` → «ОВ1.1» без изменений
 *   и «ОВ1.1 · Изм. 2» при выданном изменении 2).
 * Работает только с уже отфильтрованными глазами зрителя значениями (invoker-rights).
 */
export function renderFolderDisplayTitle(
  template: string | null | undefined,
  node: { name: string; code: string | null; customFields: CustomFieldValues },
  indicatorValues?: FolderIndicatorValues,
): string {
  const tpl = template?.trim();
  if (!tpl) return node.name;

  // Сначала разворачиваем опциональные блоки `[...]`: пустая подстановка внутри гасит весь блок.
  const withOptionals = tpl.replace(/\[([^\]]*)\]/g, (_match, inner: string) => {
    let missing = false;
    const expanded = inner.replace(/\{([^{}]+)\}/g, (_tok, key: string) => {
      const val = resolveToken(key.trim(), node, indicatorValues);
      if (val === null || val === '') {
        missing = true;
        return '';
      }
      return val;
    });
    return missing ? '' : expanded;
  });

  // Затем подставляем оставшиеся безусловные `{...}`.
  const rendered = withOptionals
    .replace(/\{([^{}]+)\}/g, (_tok, key: string) => {
      return resolveToken(key.trim(), node, indicatorValues) ?? '';
    })
    .trim();

  return rendered.length > 0 ? rendered : node.name;
}

/** Разрешает один токен `{...}` из собственных полей или показателей папки. */
function resolveToken(
  token: string,
  node: { name: string; code: string | null; customFields: CustomFieldValues },
  indicatorValues?: FolderIndicatorValues,
): string | null {
  if (token === 'name') return node.name.trim() || null;
  if (token === 'code') return node.code?.trim() || null;

  const cfId = customFieldIdOfKey(token);
  if (cfId) return scalarText(node.customFields[cfId]);

  // Поддержка `{ind.<uuid>}` и `{ind.<uuid>.<subkey>}`.
  const dotIdx = token.indexOf('.', 4);
  const indKey = dotIdx > 0 && token.startsWith('ind.') ? token.slice(0, dotIdx) : token;
  const subKey = dotIdx > 0 && token.startsWith('ind.') ? token.slice(dotIdx + 1) : null;
  const indId = indicatorIdOfKey(indKey);
  if (!indId || !indicatorValues) return null;

  const indVal = indicatorValues[indId];
  if (!indVal) return null;
  return indicatorTokenText(indVal, subKey);
}

/** Извлекает текстовое значение показателя папки для подстановки в подпись. */
function indicatorTokenText(value: FolderIndicatorValue, subKey: string | null): string | null {
  if (subKey === 'stageName' && value.kind === 'pointer_task') return scalarText(value.stageName);
  if (subKey === 'taskTitle' && value.kind === 'pointer_task') return scalarText(value.taskTitle);
  if (subKey === 'rowNumber' && value.kind === 'pointer_registry') {
    return scalarText(value.rowNumber);
  }
  if (value.kind === 'pointer_registry') return scalarText(value.v) ?? scalarText(value.rowNumber);
  return scalarText(value.v);
}

/** Преобразует скалярное значение поля/показателя в непустую строку. */
function scalarText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  if (typeof raw === 'boolean') return raw ? 'Да' : 'Нет';
  return null;
}
