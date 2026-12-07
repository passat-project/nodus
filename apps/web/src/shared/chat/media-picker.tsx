import { useEffect, useRef, useState, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../lib/use-mobile.js';
import { prefetchStickerPacks, type StickerSubmitPayload } from './sticker-api.js';
import { EmojiPanel } from './emoji-picker.js';
import { StickerPanel } from './sticker-picker.js';
import { DeletePackDialog, RenamePackDialog, type PackDialogRequest } from './sticker-pack-menu.js';
import { StickerCreateDialog } from './sticker-create-dialog.js';

/**
 * Медиа-пикер композера (#143): кнопка Smile открывает панель с вкладками
 * «Эмодзи | Стикеры» (макет владельца 28.09 — третья вкладка «Гифки»
 * зарезервирована на будущее). Габарит панели ОДИНАКОВ на обеих вкладках и
 * не меняется при переключении/фильтрации (канон оверлеев-пикеров);
 * панель живёт между выборами (канон Telegram). Попап не крадёт «вечный
 * курсор» (канон #71). Сегмент вкладок — с воздухом от границ панели.
 *
 * #288 (вердикт владельца 14.10, канон Telegram): closeOnStickerPick —
 * выбор стикера ЗАКРЫВАЕТ панель, фокус возвращается в каретку набора
 * (finalFocusRef — поле композера; без него клик по стикеру убивал каретку,
 * а панель висела). Панель раскрывается НАВЕДЕНИЕМ на Smile (задержка
 * 250мс — намеренность: кнопка в ряду с молнией и «Отправить», без неё
 * панель вспыхивала бы при каждом проводе мыши) и КЛИКОМ; открытая
 * наведением закрывается, когда курсор покинул и кнопку, и панель;
 * открытая кликом живёт по-старому (вне клика/ Esc / выбор стикера).
 * #1111: клик по кнопке панель, открытую наведением, не закрывает, а пинит
 * (канон #288) — иначе нажатие сразу после наведения читалось как
 * мгновенное закрытие; нажатие кнопки мыши отменяет ещё не сработавшее
 * открытие по наведению; grace ухода — 500мс по канону #821 (NN/g).
 *
 * ТЯЖЁЛЫЕ ДИАЛОГИ (создание/переименование/удаление пака) рендерятся ЗДЕСЬ,
 * ВНЕ поповера: клик мимо закрывает поповер и уносит потомков вместе с
 * диалогом — preventDefault на диалоге не спасает от смерти родителя
 * (репро 30.09, вердикт владельца «всё равно закрывается»). Панель только
 * запрашивает окно колбэком onHostDialog.
 */

type MediaTab = 'emoji' | 'stickers';

/** Задержка открытия по наведению: намеренность (кнопка в ряду с молнией и
 *  «Отправить» — без неё панель вспыхивала бы при каждом проводе мыши). */
const OPEN_HOVER_DELAY_MS = 250;
/** Задержка закрытия при уходе курсора с кнопки/панели (hover-intent, канон
 *  #821: NN/g — намерение свернуть контент, показанный по наведению, только
 *  когда курсор отсутствует дольше 0.5 с). Прежние 150 мс «съедали» панель
 *  при промахе на переезде к панели и при возврате на кнопку (#1111). */
const CLOSE_GRACE_MS = 500;

export function MediaPickerButton({
  onPickEmoji,
  onPickSticker,
  stickersDisabled = false,
  closeOnStickerPick = false,
  finalFocusRef,
  onOpenChange,
  children,
}: {
  onPickEmoji: (emoji: string) => void;
  onPickSticker: (payload: StickerSubmitPayload) => void;
  /** Селект/пересылка/нет права поста — вкладка стикеров заблокирована. */
  stickersDisabled?: boolean;
  /** Закрыть панель после выбора стикера + вернуть каретку (finalFocusRef). */
  closeOnStickerPick?: boolean;
  /** Куда вернуть фокус при закрытии поповера (поле композера). */
  finalFocusRef?: RefObject<HTMLElement | null>;
  /** Наружное зеркало open (#294): композер гасит плашку стикеров-подсказок,
   *  пока пикер открыт (его портал z-70 перекрыл бы плашку). */
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Телефон (#1283): эмодзи даёт системная клавиатура — панель только стикеров.
  const mobile = useIsMobile();
  const [tab, setTab] = useState<MediaTab>(mobile ? 'stickers' : 'emoji');
  const [prevMobile, setPrevMobile] = useState(mobile);
  if (prevMobile !== mobile) {
    setPrevMobile(mobile);
    setTab(mobile ? 'stickers' : 'emoji');
  }
  // #1094: вкладка стикеров после первого открытия остаётся смонтированной
  // (скрыта CSS) — возврат мгновенный, прокрутка цела, ячейки не грузятся заново.
  const [stickersMounted, setStickersMounted] = useState(false);
  if (tab === 'stickers' && !stickersMounted) setStickersMounted(true);
  const [packDialog, setPackDialog] = useState<PackDialogRequest | null>(null);
  // Наведение (#288, канон Telegram): openVia различает «открыта кликом» —
  // такая живёт до явного закрытия — и «наведением» — такая гаснет, когда
  // курсор ушёл с кнопки И панели (таймер-допуск на щель между ними).
  const openViaRef = useRef<'click' | 'hover'>('click');
  const hoverTimer = useRef<number | undefined>(undefined);
  const leaveTimer = useRef<number | undefined>(undefined);
  const clearHoverTimers = () => {
    window.clearTimeout(hoverTimer.current);
    window.clearTimeout(leaveTimer.current);
  };
  useEffect(() => clearHoverTimers, []);

  // Все переключения open — через обёртку с наружным зеркалом.
  const queryClient = useQueryClient();
  // #1198: прогрев паков и локального медиа-кэша сразу при монтировании пикера
  // (мессенджер, чаты задач/писем), чтобы первый клик по стикерам не ждал сети.
  useEffect(() => {
    prefetchStickerPacks(queryClient);
  }, [queryClient]);
  const setOpenBoth = (open: boolean) => {
    // Закрытие гасит и отложенные hover-таймеры: наведение, случившееся до
    // Esc/клика мимо, не должно воскресить панель.
    if (!open) clearHoverTimers();
    // #1094: паки — заранее, к переходу на вкладку стикеров они уже в кэше.
    if (open) prefetchStickerPacks(queryClient);
    setOpen(open);
    onOpenChange?.(open);
  };

  const scheduleCloseOnLeave = () => {
    clearHoverTimers();
    leaveTimer.current = window.setTimeout(() => setOpenBoth(false), CLOSE_GRACE_MS);
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpenBoth}>
        {/* display:contents — события мыши кнопки всплывают в обёртку, не
            ломая раскладку триггера (канон #71: фокус не крадётся). */}
        <span
          className="contents"
          // Нажатие отменяет ещё не сработавшее открытие по наведению: иначе
          // таймер успевает сработать между нажатием и отпусканием — панель
          // открывается и тут же закрывается кликом (#1111).
          onPointerDown={clearHoverTimers}
          onMouseEnter={(event) => {
            if (mobile) return;
            // Возврат курсора отменяет запланированное закрытие — в том числе
            // когда панель ещё открыта (иначе она гаснет, хотя курсор уже на
            // кнопке, #1111).
            clearHoverTimers();
            // Выделение текста: указатель заехал на кнопку с зажатой кнопкой
            // мыши — это не наведение, панель не открываем (#620, как у
            // скрепки).
            if (event.buttons !== 0 || open) return;
            hoverTimer.current = window.setTimeout(() => {
              openViaRef.current = 'hover';
              setOpenBoth(true);
            }, OPEN_HOVER_DELAY_MS);
          }}
          onMouseLeave={() => {
            if (mobile) return;
            clearHoverTimers();
            if (open && openViaRef.current === 'hover') scheduleCloseOnLeave();
          }}
        >
          <PopoverTrigger
            asChild
            onClick={(event) => {
              clearHoverTimers();
              // Панель, открытая наведением, от клика не закрывается — клик её
              // «пинит» (канон #288): иначе нажатие после наведения читается
              // как мгновенное закрытие (#1111). Radix пропускает свой toggle,
              // когда событие помечено defaultPrevented.
              if (open && openViaRef.current === 'hover') event.preventDefault();
              openViaRef.current = 'click';
            }}
          >
            {children}
          </PopoverTrigger>
        </span>
        <PopoverContent
          side="top"
          align="end"
          className="w-[min(22rem,calc(100vw-1.5rem))] p-0 md:w-88"
          // «Клик пинит» (канон #288): ЛЮБОЕ нажатие внутри панели — серия
          // эмодзи, вкладка, «⋯» пака — переводит панель в режим «открыта
          // кликом» (живёт до явного закрытия). Без пина модальное меню «⋯»
          // (Radix блокирует pointer-events снаружи меню) выглядит для
          // hover-панели уходом курсора — ложный mouseleave закрывал панель
          // ВМЕСТЕ с меню (баг-репро владельца 15.10, #294).
          onPointerDown={() => {
            openViaRef.current = 'click';
          }}
          // Курсор перетёк с кнопки в панель — отложенное закрытие отменено.
          onMouseEnter={clearHoverTimers}
          onMouseLeave={() => {
            if (openViaRef.current === 'hover') scheduleCloseOnLeave();
          }}
          // «Вечный курсор» (канон #71): попап не крадёт фокус композера.
          onOpenAutoFocus={(event) => event.preventDefault()}
          // Фокус возвращается в поле после вставки глифа (#130: «эмодзи
          // ставят серией»), а non-modal Radix по focusOutside закрывает
          // панель — уход фокуса из панели панель не гасит: закрывают Esc,
          // клик мимо и выбор стикера (closeOnStickerPick), #1112.
          onFocusOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            // Каретка возвращается в ПОЛЕ на десктопе (#288); на телефоне не
            // выкидываем экранную клавиатуру после закрытия панели стикеров (#1283).
            if (!mobile && closeOnStickerPick && finalFocusRef?.current) {
              event.preventDefault();
              finalFocusRef.current.focus();
            }
          }}
        >
          <div
            role="tablist"
            aria-label={ui.chat.emoji}
            className={cn('flex gap-1 border-b border-border px-2 pt-2 pb-1.5', mobile && 'hidden')}
          >
            <TabButton id="emoji" active={tab === 'emoji'} onSelect={setTab}>
              {ui.chat.emojiTab}
            </TabButton>
            <TabButton id="stickers" active={tab === 'stickers'} onSelect={setTab}>
              {ui.chat.stickerTab}
            </TabButton>
          </div>
          {/* Контент-зона фиксированной высоты — габарит панели не прыгает
              между вкладками (канон пикеров). */}
          <div
            className={cn(
              'flex flex-col overflow-hidden',
              mobile ? 'h-[min(60dvh,calc(var(--visual-viewport-height,100dvh)-80px))]' : 'h-80',
            )}
          >
            {tab === 'emoji' ? <EmojiPanel onPick={onPickEmoji} /> : null}
            {stickersMounted ? (
              <div className={cn('flex min-h-0 flex-1 flex-col', tab !== 'stickers' && 'hidden')}>
                <StickerPanel
                  onPick={(payload) => {
                    onPickSticker(payload);
                    if (closeOnStickerPick) setOpenBoth(false);
                  }}
                  onHostDialog={setPackDialog}
                  disabled={stickersDisabled}
                />
              </div>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
      {packDialog?.kind === 'create' ? (
        <StickerCreateDialog open onOpenChange={() => setPackDialog(null)} appendTo={null} />
      ) : null}
      {packDialog?.kind === 'append' ? (
        <StickerCreateDialog
          open
          onOpenChange={() => setPackDialog(null)}
          appendTo={packDialog.pack}
        />
      ) : null}
      {packDialog?.kind === 'rename' ? (
        <RenamePackDialog pack={packDialog.pack} onClose={() => setPackDialog(null)} />
      ) : null}
      {packDialog?.kind === 'delete' ? (
        <DeletePackDialog pack={packDialog.pack} onClose={() => setPackDialog(null)} />
      ) : null}
    </>
  );
}

function TabButton({
  id,
  active,
  onSelect,
  children,
}: {
  id: MediaTab;
  active: boolean;
  onSelect: (id: MediaTab) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={() => onSelect(id)}
      className={cn(
        'h-7 flex-1 cursor-pointer rounded-lg px-2 text-xs transition-colors',
        active
          ? 'bg-accent font-medium text-accent-foreground'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
