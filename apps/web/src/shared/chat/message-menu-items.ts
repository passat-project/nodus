import {
  BadgeCheck,
  CheckSquare,
  Copy,
  Forward,
  Link2,
  ListTodo,
  Pencil,
  Pin,
  Quote,
  Reply,
  Star,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/**
 * Чистые билдеры пунктов контекстного меню сообщения (message-menu.tsx):
 * состав, порядок, подписи, дизейблы и фильтры по правам/варианту. Побочные
 * эффекты пунктов — колбэки хоста (MessageMenuActions): билдер не знает про
 * сторы, мутации и фокус.
 */

export interface MenuItem {
  id: string;
  icon: typeof Reply;
  label: string;
  danger?: boolean;
  separatorBefore?: boolean;
  /** #243: серверная команда недоступна на летящем темпе (seq=0,
   *  id=tempId) — сервер не знает tempId; дизейбл до подтверждения
   *  (канон Telegram: с неотправленным ничего делать нельзя). */
  disabled?: boolean;
  /** #132 р.2: действие, переключающее режим селекта («Отменить выбор»/
   *  «Выбрать»), выполняется ПОСЛЕ закрытия меню — иначе контент меню
   *  морфится в противоположный набор прямо в анимации закрытия («старое
   *  меню пропало, отрендерилось новое полное»). */
  closeFirst?: boolean;
  run: () => void;
}

/** #237: набор Telegram для окна-источника «Избранного». */
const SOURCE_WINDOW_ITEMS = new Set(['copy', 'forward', 'select', 'delete']);

export interface SelectionMenuInput {
  hideFavorite: boolean;
  /** В выделении есть опрос: в «Избранное» нельзя (опрос — не запись). */
  favoriteable: boolean;
  /** В выделении есть опрос: пересылка запрещена (опрос не пересылается). */
  forwardable: boolean;
  /** В выделении есть летящие (#243): серверные команды серые. */
  selectionPending: boolean;
  onFavoriteSelected: () => void;
  onForwardSelected: () => void;
  onDeleteSelected: () => void;
  onCopySelected: () => void;
  onClearSelection: () => void;
}

/** Меню режима мультивыбора (A6, канон tdesktop). */
export function buildSelectionItems(input: SelectionMenuInput): MenuItem[] {
  const { selectionPending } = input;
  return [
    // Витрина «Избранного» (hideFavorite): звезда на свои записи —
    // self-reference, дизайн запрещает и в режиме селекта.
    ...(input.hideFavorite || !input.favoriteable
      ? []
      : [
          {
            id: 'favoriteSelected',
            icon: Star,
            label: ui.chat.favoriteSelected,
            disabled: selectionPending,
            run: input.onFavoriteSelected,
          },
        ]),
    {
      id: 'forwardSelected',
      icon: Forward,
      label: ui.chat.forwardSelected,
      disabled: selectionPending || !input.forwardable,
      run: input.onForwardSelected,
    },
    {
      id: 'deleteSelected',
      icon: Trash2,
      label: ui.chat.deleteSelected,
      danger: true,
      disabled: selectionPending,
      run: input.onDeleteSelected,
    },
    {
      id: 'copySelected',
      icon: Copy,
      label: ui.chat.copySelected,
      run: input.onCopySelected,
    },
    {
      // #132: единственная команда выхода (модель Telegram «Отменить
      // выбор»); дубль «Снять отметку» удалён — при одном выбранном они
      // делали одно и то же (снятие последнего выходит из режима).
      id: 'clearSelection',
      icon: X,
      label: ui.chat.clearSelection,
      separatorBefore: true,
      closeFirst: true,
      run: input.onClearSelection,
    },
  ];
}

/** Побочные эффекты пунктов меню одного сообщения (реализует хост). */
export interface MessageMenuActions {
  reply: () => void;
  quoteFragment: () => void;
  copy: () => void;
  edit: () => void;
  forward: () => void;
  toTask: () => void;
  markResult: (taskId: string) => void;
  pin: () => void;
  copyLink: () => void;
  favorite: () => void;
  select: () => void;
  delete: () => void;
  /** Отмена своего голоса в опросе по ПКМ (#1359 — паритет с меню «⋯»). */
  withdrawPollVote?: () => void;
}

export interface MessageMenuInput {
  message: ChatMessage;
  mine: boolean;
  /** Несвёрнутое выделение текста внутри сообщения («Цитировать фрагмент»). */
  fragment: string | null;
  /** Канал (replyMode='thread'): ответ поста живёт в треде; цитата тоже
   *  уходит в тред (не в ленту, #1027/#1139). */
  replyMode?: 'quote' | 'thread';
  isFavorite: boolean;
  canModerate: boolean;
  /** Право закреплять/откреплять сообщения в беседе (по умолчанию `true` для обратной совместимости). */
  canPin?: boolean;
  hideFavorite: boolean;
  variant?: 'source-window';
  /** Чат задачи (#252): id задачи беседы — пункт «Отметить как результат». */
  taskId: string | undefined;
  /** Момент проверки срока автозакрытия опроса (ms) из состояния хоста без Date.now() в рендере. */
  now?: number;
  actions: MessageMenuActions;
}

/** Меню одного сообщения: пункты + флаг подменю «Кто просмотрел». */
export function buildMessageItems(input: MessageMenuInput): {
  items: MenuItem[];
  showViewers: boolean;
} {
  const {
    message,
    mine,
    fragment,
    isFavorite,
    canModerate,
    canPin = true,
    hideFavorite,
    variant,
    taskId,
  } = input;
  const actions = input.actions;
  // Летящий темп (seq=0, id=tempId): серверных команд нет — сервер не
  // знает tempId (#243; канон Telegram: с неотправленным ничего делать
  // нельзя). Локальные (копировать, выделить) — доступны.
  const pending = message.seq === 0;
  const items: MenuItem[] = [
    {
      id: 'reply',
      icon: Reply,
      label: ui.chat.menu.reply,
      disabled: pending,
      run: actions.reply,
    },
  ];
  if (fragment) {
    items.push({
      id: 'quoteFragment',
      icon: Quote,
      label: ui.chat.quoteFragment,
      disabled: pending,
      run: actions.quoteFragment,
    });
  }
  const poll = message.poll;
  const pollClosed =
    poll !== null &&
    poll !== undefined &&
    (poll.closed ||
      (poll.closesAt !== null &&
        input.now !== undefined &&
        new Date(poll.closesAt).getTime() <= input.now));
  const canWithdrawPollVote =
    Boolean(poll && poll.myOptionIds.length > 0 && poll.canVote && !pollClosed) &&
    variant !== 'source-window' &&
    actions.withdrawPollVote !== undefined;
  if (canWithdrawPollVote && actions.withdrawPollVote) {
    items.push({
      id: 'withdrawPollVote',
      icon: Undo2,
      label: ui.chat.poll.withdrawVote,
      disabled: pending,
      run: actions.withdrawPollVote,
    });
  }
  items.push(
    {
      id: 'copy',
      icon: Copy,
      label: ui.chat.menu.copy,
      run: actions.copy,
    },
    {
      id: 'edit',
      icon: Pencil,
      label: ui.chat.menu.edit,
      disabled: pending,
      run: actions.edit,
    },
    {
      id: 'forward',
      icon: Forward,
      label: ui.chat.menu.forward,
      disabled: pending,
      run: actions.forward,
    },
    {
      id: 'toTask',
      icon: ListTodo,
      label: ui.chat.menu.createTask,
      disabled: pending,
      run: actions.toTask,
    },
  );
  // Чат задачи (#252): сообщение можно сделать результатом задачи.
  if (taskId) {
    items.push({
      id: 'markResult',
      icon: BadgeCheck,
      label: ui.chat.menu.markResult,
      disabled: pending,
      run: () => actions.markResult(taskId),
    });
  }
  items.push(
    {
      id: 'pin',
      icon: Pin,
      label: message.pinned ? ui.chat.unpin : ui.chat.menu.pin,
      disabled: pending,
      run: actions.pin,
    },
    {
      id: 'copyLink',
      icon: Link2,
      label: ui.chat.menu.copyLink,
      disabled: pending,
      run: actions.copyLink,
    },
    {
      id: 'favorite',
      icon: Star,
      label: isFavorite ? ui.chat.unfavorite : ui.chat.menu.favorite,
      disabled: pending,
      run: actions.favorite,
    },
    {
      id: 'select',
      icon: CheckSquare,
      label: ui.chat.menu.select,
      closeFirst: true,
      run: actions.select,
    },
    {
      id: 'delete',
      icon: Trash2,
      label: ui.chat.menu.delete,
      danger: true,
      separatorBefore: true,
      disabled: pending,
      run: actions.delete,
    },
  );
  // Пересланную копию правит только владелец исходного текста (#1072,
  // ревизия #111): копия ЧУЖИХ слов неизменна (правка исказила бы их под
  // атрибуцией «Переслано от»), свой текст — можно (оригинал не меняется;
  // сервер держит то же правило). Стикер (#143): править и копировать нечего
  // (текст пуст) — оба пункта скрываются.
  // «Удалить» на чужом — право модерации (#245): админ/владелец беседы или
  // модератор портала (группы/каналы; серверная проверка та же, I8).
  // Окно-источник (#237): только набор Telegram — copy/forward/select/
  // delete (в т.ч. без «Редактировать»: правка живёт в витрине).
  const isSticker = message.attachments.some((a) => a.kind === 'sticker');
  // Блок перехода (#380) — запись журнала, не текст: правка разошлась бы
  // с transition_records (сервер тоже отвечает 403).
  const forwardOwnText =
    !message.forwardedFrom || message.forwardedFrom.author.id === message.author.id;
  const editable =
    mine &&
    forwardOwnText &&
    !isSticker &&
    message.kind !== 'system' &&
    message.kind !== 'task_transition' &&
    message.kind !== 'letter_transition' &&
    message.kind !== 'task_action' &&
    message.kind !== 'task_press' &&
    message.kind !== 'step_message' &&
    message.kind !== 'poll' &&
    variant !== 'source-window';
  return {
    items: items.filter((item) => {
      if (variant === 'source-window' && !SOURCE_WINDOW_ITEMS.has(item.id)) return false;
      if (item.id === 'edit') return editable;
      if (item.id === 'copy') return !isSticker;
      if (item.id === 'favorite') return !hideFavorite && message.kind !== 'poll';
      if (item.id === 'pin') return canPin;
      if (item.id === 'delete') return mine || canModerate;
      // Опрос (#1121): копия/пересылка/задача не имеют смысла — правка и
      // действия живут в карточке; в v1 опрос не пересылается.
      if (message.kind === 'poll' && (item.id === 'forward' || item.id === 'toTask')) return false;
      return true;
    }),
    // «Кто просмотрел» — подменю (раунд 4, #1569): для любого живого сообщения с
    // непустым readBy (в direct сервер отдаёт readBy только автору; в групповых
    // чатах, каналах и тредах список виден всем участникам и на чужих сообщениях).
    showViewers: variant !== 'source-window' && !message.deletedAt && message.readBy.length > 0,
  };
}
