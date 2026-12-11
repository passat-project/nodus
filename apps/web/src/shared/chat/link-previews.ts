import type { ComponentType } from 'react';

/** Точка расширения (I13): реестр превью ссылок на сущности в чате.
 *  shared/chat парсит ссылки (entity-links.ts) и рендерит превью, но НЕ знает
 *  сущностей и навигации — фичи регистрируют компоненты своих видов
 *  («letter» — корреспонденция). Регистрация — побочный эффект модуля фичи,
 *  загружаемого на старте (letter-card — eager-импорт стека). */
export interface LinkPreviewProps {
  id: string;
  /** Пассивный режим для сниппетов внутри кликабельных строк (список проектов/бесед):
   *  рендерит иконку и название обычным `<span>` без ссылки и `HoverCard`. */
  passive?: boolean;
}

/** Пропы компонента содержимого `HoverCard` по `id` сущности (для чипов композера, #1395). */
export interface EntityHoverCardBodyProps {
  id: string;
}

const registry = new Map<string, ComponentType<LinkPreviewProps>>();
const hoverRegistry = new Map<string, ComponentType<EntityHoverCardBodyProps>>();

/** Лёгкий клиентский кэш последних подписей сущностей (`kind:id -> label`):
 *  убирает мигание скелетона при отправке только что выбранной ссылки (#1395). */
const instantLabelCache = new Map<string, string>();
const MAX_INSTANT_LABELS = 500;

export function registerLinkPreview(
  kind: string,
  component: ComponentType<LinkPreviewProps>,
): void {
  registry.set(kind, component);
}

export function linkPreviewFor(kind: string): ComponentType<LinkPreviewProps> | undefined {
  return registry.get(kind);
}

/** Регистрация карточки-сводки для `HoverCard` на чипах в композере (I13, #1395). */
export function registerEntityHoverPreview(
  kind: string,
  component: ComponentType<EntityHoverCardBodyProps>,
): void {
  hoverRegistry.set(kind, component);
}

export function entityHoverPreviewFor(
  kind: string,
): ComponentType<EntityHoverCardBodyProps> | undefined {
  return hoverRegistry.get(kind);
}

/** Запоминает человекочитаемое название сущности до завершения сетевого fetch превью. */
export function rememberEntityLabel(kind: string, id: string, label: string): void {
  const clean = label.trim();
  if (!clean) return;
  const key = `${kind}:${id.toLowerCase()}`;
  if (instantLabelCache.size >= MAX_INSTANT_LABELS && !instantLabelCache.has(key)) {
    const oldest = instantLabelCache.keys().next().value;
    if (oldest !== undefined) instantLabelCache.delete(oldest);
  }
  instantLabelCache.set(key, clean);
}

/** Возвращает мгновенную подпись сущности из клиентского кэша (если уже известна). */
export function cachedEntityLabel(kind: string, id: string): string | undefined {
  return instantLabelCache.get(`${kind}:${id.toLowerCase()}`);
}
