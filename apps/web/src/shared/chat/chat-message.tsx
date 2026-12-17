import { memo, type ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { MessageAvatar, MessageContent } from '@nodus/ui/components/message';
import { Bubble, BubbleContent } from '@nodus/ui/components/bubble';

import { jumpToForwardSource } from './forward-source-jump.js';
import { shortPersonName, withoutPatronymic } from '../lib/format.js';
import {
  composerKeysForConversation,
  insertMentionIntoComposer,
} from './composer-insert-registry.js';
import { personTone } from '../ui/person-tone.js';
import { attachmentsLayout, mediaBubbleWidth, MessageAttachments } from './attachments.js';
import { BubbleOutline } from './bubble-outline.js';
import { useMessagePlacement } from './chat-layout.js';
import { useChatHostNavigation } from './chat-host.js';
import { ChatMessageRow } from './chat-message-row.js';
import { useJumpStore } from './jump-store.js';
import { ForwardedHeader, ReplyHeader } from './message-headers.js';
import { MessageReactions } from './message-reactions.js';
import { MessageReplyButton } from './message-reply.js';
import { MessageMeta } from './message-meta.js';
import { PollMessageBody, pollBubbleClass, pollBubblePadding } from './poll-message.js';
import { MessageText } from './message-text.js';
import { linkCardVisible, MessageLinkPreview } from './link-preview-card.js';
import { ReactionPicker } from './reaction-picker.js';
import { stickerAttachmentOf, StickerMessageView } from './sticker-message.js';
import { TombstoneBubble } from './tombstone.js';
import { SystemMessageRow } from './system-message-row.js';
import { TransitionBlock } from './transition-block.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import { PressBlock } from './press-block.js';
import { MediaMessage, MetaGhost, MetaPin } from './message-media-bubble.js';
import { UrgentChips } from './urgent-chips.js';

/** Реакции — в собственном файле (потребитель-стикер #143); реэкспорт для
 *  точек импорта (post-card, тесты). */
export { MessageReactions } from './message-reactions.js';

/**
 * Сообщение чата по канону Битрикс24/Телеграм (вердикт владельца 14.09.2026,
 * план docs/mvp/archive/chat-messages-plan.md; имя внутрь пузыря — вердикт
 * 24.09.2026, #96): лента grouped на серии одного автора (`message-groups.ts`),
 * и серия распределяет атрибуты —
 * - имя (`showName`): только чужое и только ВНУТРИ ПЕРВОГО пузыря серии —
 *   верхней строкой облака, полужирным акцентом (реф Битрикс24: имя цветное и
 *   отличается от текста, лента читается без лишней вертикали «имя — пузырь»);
 * - аватар: один на серию, у ПОСЛЕДНЕГО сообщения — колонку аватара держит
 *   grid серии (`message-run.tsx`, #164: аватар — sticky-элемент серии,
 *   прилипает к нижней кромке ленты при прокрутке); вне серий (посты каналов,
 *   корень треда) компонента рисует аватар сама (`avatarSlot="avatar"`);
 * - хвостик (`tail`): только у ПОСЛЕДНЕГО пузыря серии, из его нижнего угла
 *   к низу аватарки (BubbleOutline, SVG-слой на боксе пузыря);
 * - мета: нижняя строка ПОД содержимым (не в строке текста) — реакции слева,
 *   пин/«изменено»/время/галочки справа (`message-meta.tsx`, общий с постами
 *   каналов); для скринридера у сообщений без видимого имени — sr-only
 *   автор (визуальное имя только у первого в серии — AT не должен терять
 *   автора).
 * Выравнивание — НАСТРОЙКА пользователя (`chat-prefs.ts`): 'one' (дефолт) —
 * все с одной стороны; 'both' — классика: свои справа. Реакции и вложения —
 * ВНУТРИ пузыря; действия — контекстное меню по правому клику (MessageMenu,
 * без панели кнопок на сообщении — вердикт владельца); ховер даёт две точки
 * входа того же меню: пилюлю базовой реакции у нижнего угла и слово
 * «Ответить» над верхней кромкой (#729, канон Telegram).
 * Стикер-сообщение (#143) — отдельная ветка без пузыря (StickerMessageView).
 */
export const ChatMessageItem = memo(function ChatMessageItem({
  message,
  mine,
  showName = false,
  avatarSlot: requestedSlot = 'avatar',
  tail = false,
  reactionsHidden = false,
  receiptsHidden = false,
  nameSuffix,
  reactionsRow,
  reactionPicker,
  textSlot,
  align: alignProp,
  showDate = false,
}: {
  message: ChatMessage;
  mine: boolean;
  /** Имя автора ВНУТРИ пузыря верхней строкой — только чужое и только первое в серии. */
  showName?: boolean;
  /** Слот аватара: 'avatar' — рисуем свой (вне серий: посты каналов, корень
   *  треда); 'none' — колонку аватара держит grid серии (message-run.tsx,
   *  #164), распорка не нужна. */
  avatarSlot?: 'avatar' | 'none';
  /** Хвостик из низа аватарки — у последнего пузыря серии. */
  tail?: boolean;
  /** Режим выделения: реакции недоступны (модель Битрикс24, #132 р.4). */
  reactionsHidden?: boolean;
  /** Витрина «Избранного» (#215): мета «просмотрено/ознакомились» выключена
   *  для ВСЕХ строк (записей и карточек-оригиналов). */
  receiptsHidden?: boolean;
  /** Доп-подпись рядом с именем автора (карточки избранного: «из <чат>»). */
  nameSuffix?: ReactNode;
  /** Замена ряда реакций (карточки избранного: личные эмодзи-метки вместо
   *  публичных чипов — #171 ревизия 04.10). */
  reactionsRow?: ReactNode;
  /** Замена ховер-пикера реакций (карточки: пилюля личных меток); получает
   *  atEnd (сторона пилюли — как у ReactionPicker). */
  reactionPicker?: (atEnd: boolean) => ReactNode;
  /** Форс выравнивания хостом (ИИ-ассистент: 'both'); дефолт — настройка
   *  пользователя chat-prefs. */
  align?: 'one' | 'both';
  /** Замена текста сообщения (ИИ-ассистент: markdown-рендер ответа, #897).
   *  Мессенджер не передаёт слот — его текст остаётся простым (канон #48). */
  textSlot?: ReactNode;
  /** Показывать короткую дату рядом со временем в служебных строках (для
   *  многодневных пачек системных логов, #733). */
  showDate?: boolean;
}) {
  const { avatarSlot, atEnd } = useMessagePlacement(mine, requestedSlot, alignProp);
  // Хозяин чата (вердикт 25.09): мессенджер навигирует внутренне, у чатов
  // карточек сущностей контекста нет — их переход к чужой беседе идёт
  // карточкой мессенджера (слайдер поверх сущности).
  const host = useChatHostNavigation();

  // Чужой пузырь — вариант card: БЕЗ рамки, контур ступенью тона поверх зоны
  // (вердикт владельца 14.09.2026, рефы Битрикс24; рамка + SVG-обводка хвоста
  // давали артефакты стыка — пузыри и хвост теперь только заливками).
  const variant = mine ? 'default' : 'card';

  // Надгробие (#163, вердикт владельца 30.09 «по ответам»): обычный пузырь
  // серии — аватар/имя/мета/хвостик несёт серия (message-groups не рвёт run),
  // внутри приглушённая строка «Сообщение удалено». Сервер оставляет его
  // только при живых ответах (якорь цепочки); контент обнулён в DTO,
  // действий нет — conversation-pane рендерит надгробие БЕЗ MessageMenu.
  if (message.deletedAt) {
    return (
      <TombstoneBubble
        message={message}
        mine={mine}
        showName={showName}
        avatarSlot={avatarSlot}
        tail={tail}
      />
    );
  }

  // Системная строка (`kind: 'system'`, #733, #313) и служебные блоки журнала
  // (#380, #55, #633, #434): запись журнала на всю ширину без пузыря.
  if (message.kind === 'system') return <SystemMessageRow message={message} showDate={showDate} />;
  if (message.kind === 'task_press' && message.block) {
    return <PressBlock message={message} showDate={showDate} />;
  }
  if (
    message.block &&
    (message.kind === 'task_transition' ||
      message.kind === 'letter_transition' ||
      message.kind === 'task_action' ||
      message.kind === 'step_message')
  ) {
    return <TransitionBlock message={message} showDate={showDate} />;
  }

  // Стикер (#143): без пузыря — крупный глиф + метка; клик — поповер пака
  // (дистрибуция «из чата»). Имя автора не выводится (канон Telegram).
  const stickerAttachment = stickerAttachmentOf(message);
  // Пилюля реакций/меток — ОДНА на все ветки формы (текст/медиа/стикер):
  // слот витрины (#171/#215) либо публичный ReactionPicker.
  const pickerNode = reactionsHidden ? null : reactionPicker !== undefined ? (
    reactionPicker(atEnd)
  ) : (
    <ReactionPicker message={message} atEnd={atEnd} />
  );
  // #729: ховер-слой пузыря — пилюля реакций (нижний угол) + слово
  // «Ответить» над верхней кромкой. Обе — точки входа, а не замена ПКМ-меню;
  // действие «Ответить» приходит из меню контекстом (message-reply.tsx).
  const hoverNodes = (
    <>
      {pickerNode}
      <MessageReplyButton mine={mine} />
    </>
  );
  if (stickerAttachment) {
    return (
      <StickerMessageView
        message={message}
        attachment={stickerAttachment}
        mine={mine}
        avatarSlot={avatarSlot}
        reactionsHidden={reactionsHidden}
        reactionsRow={reactionsRow}
        receiptsHidden={receiptsHidden}
      >
        {hoverNodes}
      </StickerMessageView>
    );
  }

  /** Клик по цитате — прыжок к оригиналу в ТОМ ЖЕ контексте (лента/тред:
   *  ответ не пересекает тред — threadRootId текущего сообщения). */
  function jumpToReply(replyId: string) {
    useJumpStore.getState().request(message.conversationId, replyId, message.threadRootId);
  }

  /** Клик по «Переслано от» — к оригиналу: общий механизм для пузыря чата и
   *  карточки поста канала (forward-source-jump.ts, вердикт 25.09). */
  function jumpForwardSource() {
    jumpToForwardSource(message, host);
  }

  // Медиа (single/gallery) — АРХИТЕКТУРА «ЧАСТЕЙ» (раунд 3 п.3/п.4):
  // отдельные блоки шапки/низа, между ними картинка; за картинкой фона нет —
  // швам неоткуда взяться. Вся композиция — MediaMessage.
  const layout = attachmentsLayout(message.attachments);
  const media = layout.mode === 'single' || layout.mode === 'gallery';
  const finSide = tail ? (atEnd ? 'right' : 'left') : null;
  const hasReactionsRow = reactionsRow !== undefined || message.reactions.length > 0;
  if (media) {
    return (
      <ChatMessageRow atEnd={atEnd} poll={message.poll !== null}>
        {avatarSlot === 'avatar' ? (
          <MessageAvatar className="overflow-visible">
            <MessageAuthorAvatar author={message.author} mine={mine} />
          </MessageAvatar>
        ) : null}
        <MessageContent>
          {showName ? null : (
            <span className="sr-only">{withoutPatronymic(message.author.displayName)}: </span>
          )}
          <MediaMessage
            message={message}
            mine={mine}
            showName={showName}
            finSide={finSide}
            onJumpToReply={jumpToReply}
            onJumpToForwardSource={jumpForwardSource}
            reactionsRow={reactionsRow}
            receiptsHidden={receiptsHidden}
          >
            {hoverNodes}
          </MediaMessage>
        </MessageContent>
      </ChatMessageRow>
    );
  }

  // Карточка OG-превью — канон (#238): флоат-мета (призрак+булавка)
  // перекрывала карточку; мета становится строкой ПОД карточкой. У опроса
  // превью ссылок нет (вопрос — не текст-сообщение).
  const linkRow = !message.poll && linkCardVisible(message.text, message.linkPreview);
  const contentWidth = mediaBubbleWidth(message.attachments, { hasTextColumn: true });
  // #1649: минимум 300dp (18.75rem) не пробивает потолок 80% ленты на узких экранах.
  const listBubbleClass = contentWidth ? 'min-w-[min(80%,18.75rem)]' : undefined;
  return (
    <ChatMessageRow atEnd={atEnd} poll={message.poll !== null}>
      {avatarSlot === 'avatar' ? (
        <MessageAvatar className="overflow-visible">
          <MessageAuthorAvatar author={message.author} mine={mine} />
        </MessageAvatar>
      ) : null}
      <MessageContent>
        {/* Имя визуально — ВНУТРИ пузыря (ниже); здесь остаётся sr-only автор
            для сообщений серии без видимого имени (AT не теряет автора). */}
        {showName ? null : (
          <span className="sr-only">{withoutPatronymic(message.author.displayName)}: </span>
        )}
        {/* mb-2 у важного (#177, ревизия приёмки 05.10): чип на нижней кромке
            выступает под пузырь — без отступа наезжал на следующий пузырь
            серии (зазор внутри серии 2px). */}
        <Bubble
          variant={variant}
          data-urgent={message.urgent || undefined}
          className={cn(message.urgent && 'mb-2', pollBubbleClass(message.poll), listBubbleClass)}
        >
          {/* Контурный слой (#155 р.10-11) — ПОД контентом: единая заливка
              силуэта (CSS-фон пузыря прозрачен); рамка селекта (толстая,
              единая с хвостиком) — второй svg слоя НАД контентом (р.2 п.1).
              data-urgent (#177): статичный warning-бордер (globals.css). */}
          <BubbleOutline side={finSide} variant={variant} />
          {/* Угол со стороны хвостика — БЕЗ скругления: прямой угол накрыт
              заливкой хвоста, штрих хвоста продолжает бордюр пузыря одной
              линией (bubble-outline.tsx, вердикт 14.09.2026). */}
          {/* Реакции и вложения — ВНУТРЬ пузыря (вердикт 14.09.2026): они
              расширяют пузырь по высоте. Зазор строк — ЦЕЛЫЕ 2px (вердикт
              #181: дробные rem при --ui-scale 1.25 округляются врозь). */}
          <BubbleContent
            className={cn(
              // Поля 10px сверху/сбоков, 6px снизу: низ — последняя строка
              // текста с ИНЛАЙН-меткой (раунд 8) либо ряд реакций; визуальный
              // низ меты ≈ 5–6css от края одинаково. leading-tight — ШТРИХ
              // контейнера (р.2 п.7): фактический шаг строк задаёт strut.
              // pb-8px = булавке MetaPin bottom-8px: низ меты ОДИНАКОВ с
              // рядами реакций (стабильность, раунд 11 п.2). Важное (#177):
              // pb-14px — резерв под чипы на нижней кромке (сквозь бордер),
              // мета поднята той же величиной (MetaPin urgent).
              'relative flex flex-col gap-[2px] px-2.5 pt-2.5 leading-tight',
              // Важное (#177, ревизия 05.10): pb-14px — резерв под чип на
              // кромке; min-w-28 — чип задаёт ширину ОДНО-СИМВОЛЬНОГО
              // пузыря (не вылезает влево за бордер, вердикт владельца).
              pollBubblePadding(message.poll, message.urgent, hasReactionsRow),
              // Опрос: 11–17 см, но не шире ленты. Проценты считаются от
              // пузыря (w-full), а не от shrink-to-fit контента (#1121).
              message.poll && 'w-fit min-w-[min(11.5cm,100cqw)] max-w-[min(100%,17cm)]',
              contentWidth && 'w-full',
              tail && (atEnd ? 'rounded-br-none' : 'rounded-bl-none'),
            )}
          >
            {/* Имя автора — ВЕРХНЯЯ строка пузыря (вердикт 24.09.2026, #96):
                только чужое и только у первого сообщения серии; цвет
                ПЕРСОНАЛЬНЫЙ (#180). -mt-[3px] — оптическая компенсация (#181). */}
            {showName ? (
              <span
                className={cn(
                  '-mt-[3px] flex min-w-0 items-baseline gap-1 text-sm leading-[19px] font-semibold',
                  personTone(message.author.id),
                )}
              >
                {/* Клик по имени — упомянуть автора в ответе (#1560, канон
                    Битрикс): реестр вставки композера беседы/треда. */}
                <button
                  type="button"
                  title={ui.chat.mentionAuthorHint}
                  aria-label={`${ui.chat.mentionAuthorHint}: ${message.author.displayName}`}
                  onClick={() => {
                    for (const key of composerKeysForConversation(
                      message.conversationId,
                      message.threadRootId,
                    )) {
                      if (
                        insertMentionIntoComposer(key, {
                          id: message.author.id,
                          label: message.author.displayName,
                        })
                      ) {
                        break;
                      }
                    }
                  }}
                  className="truncate transition-opacity hover:opacity-80"
                >
                  {shortPersonName(message.author.displayName)}
                </button>
                {nameSuffix}
              </span>
            ) : null}
            {/* Атрибуция пересылки — следующая строка пузыря (канон
                Telegram lng_forwarded). */}
            {message.forwardedFrom ? (
              <ForwardedHeader from={message.forwardedFrom} onClick={jumpForwardSource} />
            ) : null}
            {/* Цитата ответа (A2): замороженный снапшот — клик ведёт к
                оригиналу (актуальная версия + «изменено» там же). */}
            {message.reply ? (
              <ReplyHeader
                reply={message.reply}
                onFilled={mine}
                onClick={() => {
                  const reply = message.reply;
                  if (reply) jumpToReply(reply.id);
                }}
              />
            ) : null}
            {/* Вложения-карточки — ВЫШЕ текста (грамматика Битрикс24):
                карточный список сверху, затем текст. */}
            {message.attachments.length > 0 ? (
              <MessageAttachments message={message} mine={mine} />
            ) : null}
            {/* Опрос (#1121): карточка внутри пузыря; текст вопроса живёт в
                ней, а не отдельной строкой. */}
            {message.poll ? (
              <PollMessageBody message={message} mine={mine} disabled={reactionsHidden} />
            ) : null}
            {/* Текст + мета: MetaGhost (призрак в потоке — ширина карточки
                всегда вмещает метку); при OG-карточке призрак и булавка не
                рисуются — мета строкой ПОД карточкой (#238). */}
            {message.poll ? null : (
              <span
                className={cn(
                  'block',
                  showName ||
                    message.reply ||
                    message.forwardedFrom ||
                    message.attachments.length > 0
                    ? ''
                    : '-mt-[3px]',
                  hasReactionsRow && 'pb-[2px]',
                )}
              >
                {textSlot ?? <MessageText text={message.text} textFormat={message.textFormat} />}
                {hasReactionsRow || linkRow ? null : (
                  <MetaGhost message={message} mine={mine} noReceipts={receiptsHidden} />
                )}
              </span>
            )}
            {/* Карточка-цитата первой ссылки (#212): ПОД текстом — сначала
                сообщение, затем доп-контекст (канон Telegram/Slack: превью
                «just below the message»); дозревает фоном (WS), скелетон
                без сдвига макета. */}
            <MessageLinkPreview
              text={message.poll ? '' : message.text}
              preview={message.poll ? null : message.linkPreview}
            />
            {hasReactionsRow ? (
              <span className="flex items-end gap-2">
                {reactionsRow ?? <MessageReactions message={message} onFilled={mine} />}
                <MessageMeta
                  message={message}
                  onFilled={mine}
                  ticks={mine}
                  noReceipts={receiptsHidden}
                  className="ml-auto"
                />
              </span>
            ) : linkRow ? (
              /* Мета строкой под OG-карточкой — призрак и булавка гаснут (#238):
                 карточка всегда заканчивается выше метки, как в Telegram. */
              <span className="flex justify-end">
                <MessageMeta
                  message={message}
                  onFilled={mine}
                  ticks={mine}
                  noReceipts={receiptsHidden}
                />
              </span>
            ) : (
              <MetaPin
                message={message}
                mine={mine}
                noReceipts={receiptsHidden}
                urgent={message.urgent}
              />
            )}
          </BubbleContent>
          {/* Чипы важного (#177): «Ознакомлен» (получателю requireAck) +
              «Важное» (всем) — на нижней кромке, сквозь бордер. */}
          <UrgentChips message={message} />
          {/* Ховер-попап реакций (#124): кнопка у нижнего угла пузыря
              (Bubble — relative), видна по hover/focus/открытом попапе. */}
          {/* В режиме выделения реакции недоступны (модель Битрикс24, #132 р.4). */}
          {hoverNodes}
        </Bubble>
      </MessageContent>
    </ChatMessageRow>
  );
});
