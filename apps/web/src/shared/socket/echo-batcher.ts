import { getClientTabId } from '../api/client-tab-id.js';
import { useAuthStore } from '../auth-store.js';
import {
  createKeyBatcher,
  type InvalidationTier,
  type KeyBatcher,
  type KeyBatcherOptions,
} from './invalidation-batcher.js';

/**
 * Батчер инвалидаций, помнящий КТО и ИЗ КАКОЙ ВКЛАДКИ принёс ключ (#1051, #1967).
 * Сервер шлёт событие и актёру: после собственной мутации её эхо инвалидирует то,
 * что уже перезапрошено по ответу, — второй раунд той же волны.
 *
 * Гасится ТОЛЬКО эхо ТЕКУЩЕЙ вкладки (`actorId === user.id` И `originTabId === currentTabId`).
 * Правка коллеги, правка из ДРУГОЙ вкладки того же пользователя, событие без
 * `originTabId` (ИИ-ассистент, системный таймер, внешний клиент) и ключ с
 * пометкой `force` проходят всегда.
 */

/** Что известно о ключе к моменту закрытия окна. */
export interface EchoMark {
  /** Ключ принесли ТОЛЬКО события текущей вкладки текущего пользователя. */
  ownOnly: boolean;
}

export interface PushOptions {
  /** Не считать своё: значение меняется на сервере ПОСЛЕ ответа мутации
   *  (формульная запись) — автору нужно перечитать. */
  force?: boolean;
}

export interface EchoAwareBatcher extends KeyBatcher {
  push: (key: readonly unknown[], tier: InvalidationTier, options?: PushOptions) => void;
}

type Invalidate = (key: readonly unknown[], mark: EchoMark | undefined) => void;

/** Событие совершено текущим пользователем (нет автора — нет и своего события). */
export function isOwnEvent(actorId: string | null): boolean {
  return actorId !== null && actorId === useAuthStore.getState().user?.id;
}

/** Событие порождено именно ЭТОЙ вкладкой текущего пользователя (#1967). */
export function isOwnTabEvent(actorId: string | null, originTabId?: string | null): boolean {
  if (!isOwnEvent(actorId)) return false;
  return (
    typeof originTabId === 'string' && originTabId.length > 0 && originTabId === getClientTabId()
  );
}

export function createEchoBatcher(
  invalidate: Invalidate,
  options?: KeyBatcherOptions,
): {
  /** Окно батчера для одного события: все его ключи помечены автором и вкладкой-источником. */
  forEvent: (actorId: string | null, originTabId?: string | null) => EchoAwareBatcher;
  flush: () => void;
  dispose: () => void;
} {
  const marks = new Map<string, EchoMark>();
  const batcher = createKeyBatcher((key) => {
    const stamp = JSON.stringify(key);
    const mark = marks.get(stamp);
    marks.delete(stamp);
    invalidate(key, mark);
  }, options);

  return {
    forEvent(actorId, originTabId) {
      return {
        push(key, tier, options = {}) {
          const stamp = JSON.stringify(key);
          const own = isOwnTabEvent(actorId, originTabId) && options.force !== true;
          const before = marks.get(stamp);
          marks.set(stamp, {
            // Чужой или вторая вкладка среди своих снимает гашение; своё эхо его не возвращает.
            ownOnly: before === undefined ? own : before.ownOnly && own,
          });
          batcher.push(key, tier);
        },
        flush: batcher.flush,
        dispose: () => {
          batcher.dispose();
          marks.clear();
        },
      };
    },
    flush: batcher.flush,
    dispose: () => {
      batcher.dispose();
      marks.clear();
    },
  };
}
