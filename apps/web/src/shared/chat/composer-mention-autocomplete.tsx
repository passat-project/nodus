import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { Paginated, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Users } from 'lucide-react';
import { usePortalContainer } from '@nodus/ui/lib/portal-container';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../absences/absence-badge.js';
import { api } from '../api-client.js';
import { useActiveUsersList, usersKeys } from '../api/users-list.js';
import { useAuthStore } from '../auth-store.js';
import { PersonAvatar } from '../ui/person-avatar.js';

import {
  detectMentionQuery,
  mergeMentionCandidates,
  type MentionCandidate,
} from './composer-mentions.js';
import {
  useAllConversationMemberRefs,
  useCachedThreadMentionAuthors,
} from './use-mention-sources.js';
import { scrollActiveMentionIntoView, useMentionPanelFit } from './use-mention-panel-fit.js';

/**
 * Автокомплит @упоминаний композера (#176, #1753): «@»/«+» на границе слова
 * открывает панель над строкой ввода; в треде первыми идут автор поста и свежие
 * авторы ответов (без раскрытия скрытых «Следить»), далее — все участники беседы
 * (все страницы состава), живой поиск по справочнику — остальными с пометкой
 * «не в беседе». Клавиатура ↑↓ (с заворотом) / Enter / Tab — выбор, Esc — закрыть.
 */

/** Стабильная пустая ссылка для мемоизации кандидатов без лишних пересчётов. */
const EMPTY_USERS: UserListItem[] = [];

/** Состояние автокомплита: запрос у каретки + кандидаты + активный ряд. */
export function useMentionAutocomplete(
  conversationId: string | undefined,
  text: string,
  caret: number,
  threadRootId?: string | null,
  enabled = true,
) {
  const meId = useAuthStore((s) => s.user?.id);
  const query = useMemo(
    () => (enabled ? detectMentionQuery(text, caret) : null),
    [enabled, text, caret],
  );
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(0);
  const queryText = query?.query ?? '';
  useEffect(() => {
    if (!enabled) return;
    setActive(0);
    const timer = window.setTimeout(() => setDebounced(queryText), 250);
    return () => window.clearTimeout(timer);
  }, [enabled, queryText]);

  // Полный состав беседы (все страницы по 100) префетчится при открытии композера,
  // чтобы в каналах >100 участников никто не получал ложный бейдж «не в беседе» (#1753).
  const { memberRefs, membersSettled } = useAllConversationMemberRefs(conversationId, enabled);
  const threadAuthors = useCachedThreadMentionAuthors(
    enabled ? conversationId : undefined,
    threadRootId,
  );
  // Общий кэш активных сотрудников (~170 чел., staleTime 5 мин): сразу даёт должности
  // участникам при пустом «@»/«+» и мгновенную фильтрацию без миганий и прыжков строк (#2085).
  const activeUsers = useActiveUsersList({
    enabled: enabled && (Boolean(conversationId) || query !== null),
  });
  const hasActiveDirectory = Boolean(activeUsers.data);
  const directory = useQuery({
    queryKey: usersKeys.search('mention-autocomplete', debounced),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ limit: '20', status: 'active' });
      if (debounced) params.set('search', debounced);
      return api<Paginated<UserListItem>>(`/directory/users?${params}`, { signal });
    },
    // Резервный серверный поиск нужен только пока общий кэш справочника ещё не загружен (#2085).
    enabled: enabled && query !== null && debounced.length > 0 && !hasActiveDirectory,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const activeItems = activeUsers.data?.items ?? EMPTY_USERS;
  const searchDirectory =
    queryText.length > 0
      ? hasActiveDirectory
        ? activeItems
        : (directory.data?.items ?? EMPTY_USERS)
      : EMPTY_USERS;

  const candidates = useMemo<MentionCandidate[]>(
    () =>
      mergeMentionCandidates(memberRefs, searchDirectory, queryText, meId, {
        threadAuthors,
        membersSettled,
        memberProfiles: activeItems,
      }),
    [memberRefs, searchDirectory, queryText, meId, threadAuthors, membersSettled, activeItems],
  );

  return { query, candidates, active, setActive };
}

/** Полное упоминание-состояние поля ввода (#176): каретка поля, dismissed-@,
 *  вставка токена, обработчик клавиш. Используется композером (реестр
 *  стора черновиков) и окном вложений (#239 — локальный реестр подписи);
 *  insertMention пишет текст+реестр ХОСТА и возвращает новую каретку. */
export function useComposerMentions(opts: {
  conversationId: string | undefined;
  threadRootId?: string | null;
  /** Выключает запросы и автокомплит, когда рендерится `RichChatField` (#1753). */
  enabled?: boolean;
  text: string;
  /** Вставка чипа хостом: (start, end, id, label) → новая каретка | null. */
  insertMention: (atStart: number, atEnd: number, id: string, label: string) => number | null;
  inputRef: { current: HTMLTextAreaElement | null };
}) {
  const [caret, setCaret] = useState(0);
  // dismissed-старт «@»: Esc закрыл панель — она не откроется снова, пока
  // пользователь не начнёт ДРУГОЙ «@» (иной start). state, не ref: Esc
  // обязан закрыть панель немедленно (рендер), а не ждать чужого обновления.
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const autocomplete = useMentionAutocomplete(
    opts.conversationId,
    opts.text,
    caret,
    opts.threadRootId,
    opts.enabled ?? true,
  );
  // setActive — стабилен (useState-сеттер): reset не пересоздаётся зря.
  const setActiveCandidate = autocomplete.setActive;
  // Как только пользователь стёр триггер или ушёл с позиции dismissedStart,
  // сбрасываем подавление — повторный ввод «@»/«+» в том же месте откроет панель (#2085).
  if (dismissedStart !== null && autocomplete.query?.start !== dismissedStart) {
    setDismissedStart(null);
  }
  const open = autocomplete.query !== null && autocomplete.query.start !== dismissedStart;

  const syncCaret = (el: HTMLTextAreaElement) => setCaret(el.selectionStart ?? 0);

  function pick(index: number) {
    const query = autocomplete.query;
    const candidate = autocomplete.candidates[index];
    if (!query || !candidate) return;
    // Вставка ЧИПА через реестр хоста (#228): в поле ложится видимое
    // ИМЯ + пробел (без «@»); каретка — НАСТОЯЩАЯ позиция за пробелом.
    const caretAt = opts.insertMention(query.start, query.end, candidate.id, candidate.displayName);
    if (caretAt === null) return;
    requestAnimationFrame(() => {
      const el = opts.inputRef.current;
      if (el) {
        el.setSelectionRange(caretAt, caretAt);
        setCaret(caretAt);
      }
    });
  }

  function dismiss() {
    setDismissedStart(autocomplete.query?.start ?? null);
  }

  /** Новая сессия поля (окно вложений живёт одним хуком на все открытия,
   *  приёмка 13.11): Esc-«закрыто до этого @» и старая каретка не должны
   *  переноситься в следующий чат — иначе «@» в той же позиции молчит. */
  const reset = useCallback(() => {
    setDismissedStart(null);
    setCaret(0);
    setActiveCandidate(0);
  }, [setActiveCandidate]);

  /** KeyUp поля: синк каретки (источник запроса автокомплита). Стрелки
   *  нативны — в поле видимый текст, скрытой разметки нет (#228). */
  function handleKeyUp(el: HTMLTextAreaElement) {
    setCaret(el.selectionStart ?? 0);
  }

  return { autocomplete, open, caret, syncCaret, pick, dismiss, handleKeyUp, reset };
}

/** Обработка клавиш панели: возвращает true, если событие съедено (композер
 *  не должен реагировать — чистый Enter НЕ отправляет, ↑ НЕ правит последнее).
 *  Enter с модификатором не съедается (#777) — уходит в композер и переносит
 *  строку; Esc без кандидатов гасит панель. */
export function mentionAutocompleteKeydown(
  event: KeyboardEvent<HTMLTextAreaElement>,
  state: { open: boolean; count: number; active: number; setActive: (i: number) => void },
  onPick: (index: number) => void,
  onClose: () => void,
): boolean {
  if (!state.open) return false;
  const last = state.count - 1;
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault();
      state.setActive(state.active >= last ? 0 : state.active + 1);
      return true;
    case 'ArrowUp':
      event.preventDefault();
      state.setActive(state.active <= 0 ? last : state.active - 1);
      return true;
    case 'Enter':
      // Модифицированный Enter — НЕ выбор кандидата (#777): возвращаем false,
      // событие уходит в конвейер композера, где модифицированный Enter —
      // перенос строки. Чистый Enter выбирает кандидата (и не отправляет).
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
      if (state.count > 0) {
        event.preventDefault();
        onPick(state.active);
      }
      return true;
    case 'Tab':
      if (state.count > 0) {
        event.preventDefault();
        onPick(state.active);
      }
      return true;
    case 'Escape':
      event.preventDefault();
      onClose();
      return true;
    default:
      return false;
  }
}

/** Параметры ширины панели @упоминаний: просторная ширина, чтобы полное ФИО
 *  с бейджем «не в беседе» помещалось на одной строке, а должность ниже
 *  умещала ~50+ символов в одну строку с обрезкой и title (#2085). */
const MENTION_PANEL_FIT_OPTIONS = { minWidth: 440, maxWidth: 500 } as const;

/** Панель-список кандидатов: ПОРТАЛ в контейнер области/body поверх окна, НЕ перехватывает
 *  фокус (клики по строкам — mousedown с preventDefault, каретка в поле).
 *  Внутри скролл до 360px; место — flip/size/shift по вьюпорту (use-mention-panel-fit, #844).
 *  Имя-фамилия показываются полностью, бейдж «не в беседе» — справа на линии имени,
 *  должность — мелким текстом под именем в одну строку с обрезкой и title (ровный ритм
 *  высоты строк по MD3 / Carbon / PeoplePicker, #2085). */
export function MentionAutocompletePanel({
  candidates,
  active,
  onHover,
  onPick,
  anchorRef,
}: {
  candidates: MentionCandidate[];
  active: number;
  onHover: (index: number) => void;
  onPick: (index: number) => void;
  /** Поле, над которым панель: от его rect считается доступная высота. */
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  // Контейнер порталов текущей вкладки/области (фоллбэк на document.body вне провайдера).
  const portalContainer = usePortalContainer();
  const { listRef, style } = useMentionPanelFit(anchorRef, MENTION_PANEL_FIT_OPTIONS);
  useLayoutEffect(() => {
    scrollActiveMentionIntoView(listRef.current, active);
  }, [active, candidates.length, listRef]);
  return createPortal(
    <div
      ref={listRef}
      role="listbox"
      style={style}
      /* Колесо: модальный Radix Dialog вешает на document wheel-лок
         (react-remove-scroll) и гасит прокрутку всего, что вне DialogContent —
         портал панели туда не входит. Гасим всплытие ДО document-локи: нативная
         прокрутка списка (overscroll-contain) при этом работает. Один приём на
         оба хоста — поведение колеса одинаково. */
      onWheel={(event) => event.stopPropagation()}
      className="pointer-events-auto z-[80] overflow-x-hidden overflow-y-auto overscroll-contain rounded-2xl border border-border bg-popover p-1 text-popover-foreground shadow-sm"
    >
      {candidates.length === 0 ? (
        <span className="block px-3 py-2 text-sm text-muted-foreground">
          {ui.chat.mentionAutocompleteEmpty}
        </span>
      ) : (
        candidates.map((candidate, i) => {
          const isActive = i === active;
          const showNotInConversation = !candidate.inConversation && !candidate.membershipPending;
          const hasSubtitle = Boolean(candidate.positionName);
          return (
            <span
              key={candidate.id}
              role="option"
              aria-selected={isActive}
              className={cn(
                'flex min-h-[2.75rem] cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5',
                isActive && 'bg-accent',
              )}
              onMouseDown={(e) => {
                e.preventDefault(); // каретка остаётся в textarea
                onPick(i);
              }}
              onMouseMove={() => onHover(i)}
            >
              {candidate.isAll ? (
                // «Все» (#224): иконка группы вместо аватара человека.
                <span className="flex size-[1.8rem] shrink-0 items-center justify-center rounded-full bg-muted">
                  <Users className="size-4 text-foreground" strokeWidth={1.75} />
                </span>
              ) : (
                <PersonAvatar
                  name={candidate.displayName}
                  avatarUrl={candidate.avatarUrl}
                  decorative
                  className="size-[1.8rem] shrink-0"
                  fallbackClass="text-[10px]"
                />
              )}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 items-start justify-between gap-2">
                  <span
                    data-mention-name
                    className="min-w-0 flex-1 text-sm leading-snug font-medium break-words text-foreground"
                  >
                    {candidate.displayName}
                    {/* Упоминаемого сейчас нет на месте — значок причины у имени (#1097). */}
                    {candidate.isAll ? null : (
                      <AbsenceBadge
                        userId={candidate.id}
                        className="ml-1.5 inline-flex align-[-2px]"
                      />
                    )}
                  </span>
                  {showNotInConversation ? (
                    <span
                      data-mention-not-in-chat
                      className={cn(
                        'shrink-0 rounded-md border border-border/75 px-1.5 py-0.5 text-label-xs leading-tight whitespace-nowrap text-muted-foreground',
                        isActive ? 'bg-popover/85' : 'bg-muted',
                      )}
                    >
                      {ui.chat.mentionNotInConversation}
                    </span>
                  ) : null}
                </span>
                {hasSubtitle ? (
                  <span
                    data-mention-position
                    title={candidate.positionName ?? undefined}
                    className="block truncate text-label-sm leading-snug text-muted-foreground"
                  >
                    {candidate.positionName}
                  </span>
                ) : null}
              </span>
            </span>
          );
        })
      )}
    </div>,
    portalContainer ?? document.body,
  );
}
