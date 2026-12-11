import type { EntityMentionKind } from '@nodus/contracts';

/** Данные вставляемой ссылки на сущность в редактор композера (#1395). */
export interface EntityLinkInsertPayload {
  kind: EntityMentionKind;
  id: string;
  label: string;
}

/** Целевой композер в реестре вставки (регистрируется `RichChatField` по `focusId`). */
export interface ComposerInsertTarget {
  /** Запомнить текущую позицию курсора/выделения перед открытием диалога «Ссылка». */
  captureSelection: () => void;
  /** Вставить живой чип `NodusEntityLink` + пробел в сохранённую (или текущую) позицию. */
  insertEntityLink: (payload: EntityLinkInsertPayload) => void;
}

const registry = new Map<string, ComposerInsertTarget>();

/** Регистрирует активный `RichChatField` для вставки ссылок из глобального диалога скрепки. */
export function registerComposerInsert(focusId: string, target: ComposerInsertTarget): void {
  registry.set(focusId, target);
}

/** Снимает регистрацию композера при размонтировании (только если ссылка совпадает). */
export function unregisterComposerInsert(focusId: string, target: ComposerInsertTarget): void {
  if (registry.get(focusId) === target) {
    registry.delete(focusId);
  }
}

/** Снимает снапшот выделения редактора перед открытием окна выбора ссылки из скрепки. */
export function captureComposerSelection(focusId: string): void {
  registry.get(focusId)?.captureSelection();
}

/** Вставляет живой чип сущности в сохранённую позицию курсора целевого композера. */
export function insertEntityLinkIntoComposer(
  focusId: string,
  payload: EntityLinkInsertPayload,
): boolean {
  const target = registry.get(focusId);
  if (!target) return false;
  target.insertEntityLink(payload);
  return true;
}
