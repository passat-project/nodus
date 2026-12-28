import { toast } from 'sonner';
import { ui } from '@nodus/contracts';

import { getActiveTabPathname } from './active-tab-router.js';

/** Канонический путь раздела для вида карточки (#1961): при копировании ссылки
 *  из чата (`/chat/<id>`) или чужого раздела адрес остаётся чистым и не тянет
 *  в URL чужую беседу. */
const CANONICAL_CARD_PATH: Partial<Record<string, string>> = {
  task: '/tasks',
  project: '/projects',
  letter: '/letters',
  employee: '/company',
  counterparty: '/crm',
};

/** Deep-link на карточку сущности стека (ADR-0009): `?cards=kind:id`
 *  открывает раздел с карточкой поверх (восстановление из URL уже
 *  работает). «Копировать ссылку» — пункт меню строк всех журналов
 *  (вердикт владельца 15.09.2026). Тип — структурный (shared не знает
 *  о app/shell). */
export function cardLink(ref: { kind: string; id: string }): string {
  const canonical = CANONICAL_CARD_PATH[ref.kind];
  const activePathname = getActiveTabPathname();
  const pathname = canonical ?? (activePathname.startsWith('/chat') ? '/' : activePathname);
  return `${window.location.origin}${pathname}?cards=${ref.kind}:${ref.id}`;
}

/** Скопировать ссылку на карточку в буфер + тост подтверждения. */
export async function copyCardLink(ref: { kind: string; id: string }): Promise<void> {
  try {
    await navigator.clipboard.writeText(cardLink(ref));
    toast.success(ui.common.linkCopied);
  } catch {
    toast.error(ui.common.copyError);
  }
}
