import { Fragment, useContext, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { MobileChatLayout, useChatAlignment } from './chat-layout.js';
import { feedEnterAnimationClass, getMessageEnterKind } from './feed-enter-motion.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import type { MessageRun } from './message-groups.js';
import { stableMessageKey } from './message-key.js';
import type { RunPart } from './message-run-parts.js';

/**
 * Серия сообщений одного автора — grid «колонка аватара + пузыри» (#164,
 * вердикт владельца 30.09, референсы Telegram/Битрикс24). Аватар вынесен ИЗ
 * строки последнего сообщения в отдельный элемент серии: колонка 1,
 * `grid-row: 1 / N+1`, `align-self: end`, `position: sticky; bottom: 8px`.
 * Пока серия уходит за нижний сгиб вьюпорта, аватар прижат к нижней кромке
 * ленты (над композером); у конца серии встаёт на обычное место у последнего
 * пузыря. Один высокий пузырь работает тем же механизмом (его строка — вся
 * серия). Чистый CSS без JS-замеров (антипример coder/coder#27673: ручной
 * расчёт sticky давал 902 forced layout на 151 сообщение; нативный sticky
 * внутри секции-контейнера бесплатен).
 *
 * Канон серий не менялся (message-groups.ts): имя автора — чужое и только
 * у первого пузыря, хвостик — у последнего; аватар — у КАЖДОЙ серии (свои и
 * чужие — так было у последнего пузыря и до #164; баг-урок приёмки 30.09:
 * «моя аватарка пропала» — свои серии без аватара не канон). В режиме
 * «По обе стороны» своя серия зеркалится: аватар — в колонке СПРАВА (как
 * раньше row-reverse у Message).
 *
 * Окно ленты (#1134, use-feed-window): механизм локален для контейнера серии
 * и потому совместим с оконной виртуализацией на распорках (in-flow окно +
 * spacer'ы, стиль react-virtuoso) — серия и есть блок окна, в поток она
 * передаётся без срезки. Длинная серия режется на части (message-run-parts.ts):
 * в окне ленты (`FeedWindowBlocks`) части одной серии рендерятся в общей
 * CSS-сетке `subgrid` с ОДНИМ общим липким аватаром (`omitAvatar` у частей),
 * а вне окна `MessageRunView` рендерит свой липкий аватар сам; имя и хвостик
 * всегда идут по краям СЕРИИ (`part.head` / `part.tail`). Виртуализатор с
 * абсолютным позиционированием строк (react-window) вынимает строки из
 * grid-потока — sticky с ним невозможен.
 */

/** Атрибуты строки серии, вычисленные компонентой (дистрибуция канона). */
export interface MessageRunItemAttrs {
  /** Имя автора внутри первого пузыря — чужие серии (в групповых чатах). */
  showName: boolean;
  /** Хвостик из низа аватарки — последний пузырь серии. */
  tail: boolean;
  /** Grid-позиция строки: растянуть на обёртке хоста (MessageScrollerItem). */
  style: CSSProperties;
}

export function MessageRunView({
  run,
  part,
  showName,
  spacing = 'chat',
  dividerBeforeId = null,
  divider,
  renderItem,
  renderAvatar,
  align: alignProp,
  omitAvatar = false,
}: {
  run: MessageRun;
  /** `run` — часть серии (message-run-parts.ts): имя и хвостик — только у
   *  краёв серии. Серия целиком — без пропа. */
  part?: Pick<RunPart, 'head' | 'tail'>;
  /** Показывать имя автора в первом пузыре (чужие серии в групповых). */
  showName: boolean;
  /** Форс выравнивания хостом (ИИ-ассистент: 'both' — пользователь справа,
   *  конвенция харнесов в узкой колонке); дефолт — настройка пользователя. */
  align?: 'one' | 'both';
  /** Вертикальный ритм серии: 'chat' — пузыри слипаются в блок (2px, канон
   *  чатов); 'feed' — посты канала 6px (вердикт 01.10 #175: 2px между
   *  карточками «слипшиеся», межавторские 12px сохраняются — разница есть,
   *  как в Битриксе, но мягче). */
  spacing?: 'chat' | 'feed';
  /** Разделитель непрочитанных ставится ПЕРЕД этим сообщением серии. */
  dividerBeforeId?: string | null;
  /** Содержимое разделителя; обёртка хоста (MessageScrollerItem) внутри. */
  divider?: ReactNode;
  /** Строка сообщения: обёртки хоста (скроллер/меню/выбор) + ChatMessageItem
   *  с attrs; аватар и колонку серии рисует эта компонента (avatarSlot="none"). */
  renderItem: (message: MessageRun['items'][number], attrs: MessageRunItemAttrs) => ReactNode;
  /** Замена аватара серии для не-человеческих авторов (ИИ-ассистент): хост
   *  рисует свой глиф вместо карточки сотрудника; дефолт — MessageAuthorAvatar. */
  renderAvatar?: (run: MessageRun) => ReactNode;
  /** Режим внутри группы окна ленты (FeedWindowBlocks): сетка наследует
   *  колонки родителя через `subgrid`, а единственный липкий аватар рисует
   *  общий контейнер серии на все её видимые части. */
  omitAvatar?: boolean;
}) {
  // Разделитель считается строкой только когда он ДЕЙСТВИТЕЛЬНО внутри этой
  // серии (firstUnreadId — глобальный по ленте): лишняя строка сдвинула бы
  // точку освобождения sticky-аватара на высоту строки.
  const hasDivider = dividerBeforeId !== null && run.items.some((m) => m.id === dividerBeforeId);
  const rowCount = run.items.length + (hasDivider ? 1 : 0);
  // «По обе стороны»: своя серия зеркалится — аватар справа (баг-урок 30.09:
  // свои серии несут аватар так же, как чужие). Хук — ДО условия (Rules of
  // Hooks: закорачивание && пропускал вызов у mine-серий — P1 валидатора).
  const mobile = useContext(MobileChatLayout);
  const prefAlign = useChatAlignment();
  const align = alignProp ?? prefAlign;
  const atEnd = run.mine && align === 'both';
  const opensSeries = part?.head ?? true;
  const closesSeries = part?.tail ?? true;
  const avatarEnterClass =
    run.items.length === 1
      ? feedEnterAnimationClass(getMessageEnterKind(stableMessageKey(run.first)))
      : null;
  let row = 0;
  return (
    <div
      data-slot="message-run"
      className={cn(
        omitAvatar ? 'col-span-full grid min-w-0 grid-cols-subgrid' : 'grid min-w-0 gap-x-2',
        spacing === 'feed' ? 'gap-y-1.5' : 'gap-y-0.5',
        !omitAvatar && mobile && atEnd
          ? 'grid-cols-1'
          : !omitAvatar &&
              (atEnd ? 'grid-cols-[minmax(0,1fr)_2rem]' : 'grid-cols-[2rem_minmax(0,1fr)]'),
      )}
    >
      {omitAvatar || (mobile && atEnd) ? null : (
        <div
          data-slot="message-run-avatar"
          data-avatar-entering={avatarEnterClass ? 'true' : undefined}
          className={cn('sticky bottom-2 self-end', avatarEnterClass)}
          style={{ gridColumn: atEnd ? 2 : 1, gridRow: `1 / ${rowCount + 1}` }}
        >
          {/* Аватар серии (#728): у чужой — кнопка карточки сотрудника. */}
          {renderAvatar ? (
            renderAvatar(run)
          ) : (
            <MessageAuthorAvatar author={run.last.author} mine={run.mine} />
          )}
        </div>
      )}
      {run.items.map((message) => {
        const stableKey = stableMessageKey(message);
        const dividerHere = message.id === dividerBeforeId;
        const cells: ReactNode[] = [];
        if (dividerHere) {
          row += 1;
          cells.push(
            <div
              key={`unread-divider-${stableKey}`}
              data-divider-for={message.id}
              className="relative z-[2]"
              style={{ gridColumn: '1 / -1', gridRow: row }}
            >
              {divider}
            </div>,
          );
        }
        row += 1;
        cells.push(
          <Fragment key={stableKey}>
            {renderItem(message, {
              showName: showName && opensSeries && message.id === run.first.id,
              tail: closesSeries && message.id === run.last.id,
              style: { gridColumn: atEnd ? 1 : 2, gridRow: row },
            })}
          </Fragment>,
        );
        return cells;
      })}
    </div>
  );
}
