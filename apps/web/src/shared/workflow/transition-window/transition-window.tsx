import { TransitionWindowSession } from './transition-window-session.js';
import type { TransitionWindowProps } from './window-context.js';

/** Ошибка отправки, которую окно показывает у себя (422/409 от сервера). */
export type { TransitionWindowError, WindowSource } from './window-context.js';

/**
 * Окно перехода (#380): диалог по центру, разделы по настройке кнопки ∪
 * гейтам, живой список условий, пессимистичная отправка. `mode="preview"` —
 * настоящее окно без данных; `variant="press"` — окно своей отметки (#434).
 *
 * Монтирует сессию только при `open` с ключом `(transition.id, entityId, variant, mode)`,
 * чтобы при закрытии/повторном открытии или смене кнопки черновик, страница и локальные
 * флаги всегда сбрасывались начисто (W16-14).
 */
export function TransitionWindow(props: TransitionWindowProps) {
  if (!props.open) return null;
  const sessionKey = `${props.transition.id}:${props.context?.entityId ?? ''}:${props.variant ?? 'transition'}:${props.mode}`;
  return <TransitionWindowSession key={sessionKey} {...props} />;
}
