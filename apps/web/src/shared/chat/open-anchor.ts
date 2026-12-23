import type { ConversationListItem } from '@nodus/contracts';

import type { FeedPosition } from './feed-position-store.js';
import { JUMP_TTL_MS, type JumpTarget } from './jump-store.js';

export interface OpenAnchorDecision {
  /** true — авто-догон выключен, пока якорь не встал (снимает исполнитель якоря). */
  anchoring: boolean;
  /** Jump-цель открытия (цитата/пин-бар/«Переслано от»): побеждает остальные
   *  якоря — ленту ведёт ОДИН механизм. null — jump-запроса нет. */
  jump: Pick<JumpTarget, 'messageId' | 'nonce'> | null;
  /** Запомненное место чтения (#1135): лента открывается на нём. null — места нет. */
  position: FeedPosition | null;
}

/**
 * Решение об якоре открытия ленты (раунд 4) — ЧИСТАЯ функция, принимается
 * ОДИН раз на маунте тела ленты и только ПО готовности списка бесед:
 * при холодном deep-link список ещё грузится, myLastReadSeq неизвестен —
 * прежнее «unreadCount на маунте» молча открывало ленту в конец, и авто-догон
 * прочитывал весь хвост (вердикт раунда 3: «отправили 100 — открываю в
 * конце»). Гейт готовности списка живёт в conversation-pane.
 *
 * Приоритеты: активный (TTL) jump-запрос ЭТОЙ беседы (лента, не тред)
 * ПОБЕЖДАЕТ — иначе якорь непрочитанных и исполнитель прыжка дёргали ленту
 * по очереди («чат дёргается, навигация с 3–4 попыток», вердикт раунда 3).
 * Дальше — запомненное место чтения (читал историю и ушёл; как в Telegram
 * Desktop, где сохранённый `scrollTopItem` побеждает «к непрочитанному»):
 * непрочитанные копятся внизу со счётчиком на стрелке. Без места:
 * unreadCount > 0 → якорь на первом seq > myLastReadSeq; иначе низ.
 */
export function decideOpenAnchor(
  conversationId: string,
  conversation: ConversationListItem | null,
  options: { jumpTarget: JumpTarget | null; position?: FeedPosition | null; now?: number },
): OpenAnchorDecision {
  const now = options.now ?? Date.now();
  const target = options.jumpTarget;
  const jumpWins =
    target !== null &&
    target.conversationId === conversationId &&
    target.threadRootId === null &&
    now - target.requestedAt <= JUMP_TTL_MS;
  if (jumpWins && target) {
    return {
      anchoring: true,
      jump: { messageId: target.messageId, nonce: target.nonce },
      position: null,
    };
  }
  if (options.position) return { anchoring: true, jump: null, position: options.position };
  return { anchoring: (conversation?.unreadCount ?? 0) > 0, jump: null, position: null };
}
