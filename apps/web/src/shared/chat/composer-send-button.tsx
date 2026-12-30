import { useEffect, useState, type ComponentProps, type RefObject } from 'react';
import { Check, Loader2, Smile, Square, Sticker } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { isTouchOrMobile, useIsMobile } from '../lib/use-mobile.js';
import { SendHexIcon } from '../ui/send-hex-icon.js';
import { MediaPickerButton } from './media-picker.js';
import type { VoiceHoldBinding } from './voice/use-voice-hold.js';
import { VoiceMicButton } from './voice/voice-mic-button.js';

/** Отправка/галка и мик — ОДИН габарит ghost-кнопки (size-8):
 *  переключение не двигает строку; заливки НЕТ — гексагон в
 *  семье значков, тон темнее (вердикт 24.09, раунды 4–5).
 *
 *  `running` — хост ведёт прогон (ассистент): в том же слоте красный
 *  квадрат «Остановить» (вердикт владельца 17.11.2026). `alwaysVisible` —
 *  хост показывает отправку всегда, даже на пустом поле. */
export function ComposerSendButton({
  sendVisible,
  editing,
  align,
  running = false,
  onStop,
  stopLabel,
  alwaysVisible = false,
  voiceEnabled = true,
  voiceUploading = false,
  voiceHold,
  onStartVoice,
  sendPulseNonce = 0,
}: {
  sendVisible: boolean;
  /** Режим правки — галка «Сохранить» вместо гексагона. */
  editing: boolean;
  align: string;
  /** Активный прогон: слот отправки — «Остановить» (красный квадрат). */
  running?: boolean;
  onStop?: () => void;
  /** Подпись «Остановить» из i18n ХОСТА (общий композер не знает модулей). */
  stopLabel?: string;
  /** Показывать отправку всегда (гексагон на пустом поле). */
  alwaysVisible?: boolean;
  /** Разрешена ли запись голосовых в текущем хосте (#1172). */
  voiceEnabled?: boolean;
  /** Идёт загрузка голосового черновика. */
  voiceUploading?: boolean;
  /** Мобильное удержание микрофона (#1301); без него — клик. */
  voiceHold?: VoiceHoldBinding;
  /** Клик по микрофону — старт записи голосового сообщения (#1172). */
  onStartVoice?: () => void;
  /** Счётчик отправок: запускает короткий тактильный импульс иконки в момент сабмита (#1525). */
  sendPulseNonce?: number;
}) {
  // Краткое удержание иконки отправки на время импульса запуска (180 мс, #1525):
  // синхронное обновление состояния в рендере (паттерн React 19, как в ReadTicks)
  // исключает промежуточный кадр мигания микрофона при синхронной очистке черновика
  // и ложный `composer-send-launch` при наборе следующего сообщения.
  const [pulse, setPulse] = useState({ prev: sendPulseNonce, launching: false });
  if (pulse.prev !== sendPulseNonce) {
    setPulse({ prev: sendPulseNonce, launching: true });
  }
  const launching = pulse.launching;
  useEffect(() => {
    if (!launching) return undefined;
    const timer = window.setTimeout(() => setPulse((s) => ({ ...s, launching: false })), 180);
    return () => window.clearTimeout(timer);
  }, [launching, sendPulseNonce]);

  const showSend = sendVisible || alwaysVisible || launching;
  const [vis, setVis] = useState({ prev: showSend, switched: false });
  if (vis.prev !== showSend) {
    setVis({ prev: showSend, switched: true });
  }
  const switched = vis.switched;

  if (running) {
    return (
      <Button
        key="stop"
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          /* Квадрат — белый в ОБЕИХ темах: `destructive-foreground` в тёмной
             теме уходит в почти-чёрный и на красной заливке читался дыркой. */
          'shrink-0 rounded-full bg-destructive text-white hover:bg-destructive/90 hover:text-white',
          align,
        )}
        aria-label={stopLabel}
        title={stopLabel}
        onClick={(event) => {
          // Явно блокируем всплытие и нативный submit формы: без `key="stop"`
          // и `preventDefault` синхронная смена `running → false` могла превратить
          // этот же DOM-элемент в `type="submit"` до завершения клика (#2039).
          event.preventDefault();
          event.stopPropagation();
          onStop?.();
        }}
      >
        <Square className="size-3.5 fill-current" strokeWidth={0} />
      </Button>
    );
  }
  return showSend ? (
    <Button
      key="send"
      type="submit"
      variant="ghost"
      size="icon"
      disabled={voiceUploading}
      onPointerDown={(event) => {
        // На телефоне предотвращаем потерю фокуса поля при тапе на отправку,
        // чтобы экранная клавиатура не прыгала после каждого сообщения (#1283).
        if (isTouchOrMobile()) event.preventDefault();
      }}
      /* Акцент info — тот же токен, что закреп/цитаты/бар
         пересылки (вердикт 24.09: «нравится цвет цитат и
         закрепов»; смена оттенка акцента = одна строка темы). */
      /* Акцент держится и в ховере: ghost-вариант красит текст в foreground,
         гексагон под курсором чернел (вердикт 17.11.2026). */
      className={cn('shrink-0 text-info hover:text-info', align)}
      aria-label={editing ? ui.common.save : ui.tasks.send}
      title={editing ? ui.common.save : ui.tasks.send}
    >
      {voiceUploading ? (
        <Loader2 className="size-4 animate-spin" strokeWidth={2} />
      ) : editing ? (
        <span key="edit-check" className="composer-icon-pop inline-flex">
          <Check className="size-5" strokeWidth={2} />
        </span>
      ) : (
        <span
          key={launching ? `launch-${sendPulseNonce}` : 'send-idle'}
          className={cn(
            'inline-flex',
            launching ? 'composer-send-launch' : switched && 'composer-icon-pop',
          )}
        >
          <SendHexIcon className="size-5" />
        </span>
      )}
    </Button>
  ) : (
    <VoiceMicButton
      key="voice"
      align={align}
      disabled={!voiceEnabled || !onStartVoice}
      hold={voiceHold}
      onStart={onStartVoice ?? (() => undefined)}
      iconClassName={switched ? 'composer-icon-pop' : undefined}
    />
  );
}

/** Правый слот композера: медиа-пикер «Эмодзи | Стикеры» (#130/#143) либо кнопка голоса (#1172). */
export function ComposerMediaSlot({
  emojiPicker,
  align,
  onPickEmoji,
  onPickSticker,
  finalFocusRef,
  stickersDisabled,
  onOpenChange,
  voiceAllowed,
  voiceHold,
  onStartVoice,
}: {
  emojiPicker: boolean;
  align: string;
  onPickEmoji: (emoji: string) => void;
  onPickSticker: ComponentProps<typeof MediaPickerButton>['onPickSticker'];
  finalFocusRef: RefObject<HTMLElement | null>;
  stickersDisabled: boolean;
  onOpenChange: (open: boolean) => void;
  voiceAllowed: boolean;
  voiceHold?: VoiceHoldBinding;
  onStartVoice: () => void;
}) {
  const mobile = useIsMobile();
  if (!emojiPicker) {
    // На телефоне (ассистент) не тратим ширину на неактивную заглушку микрофона (#1283).
    if (mobile && !voiceAllowed) return null;
    /* Голос вместо смайлов (вердикт владельца 17.11.2026, #1172). */
    return (
      <VoiceMicButton
        align={align}
        disabled={!voiceAllowed}
        hold={voiceHold}
        onStart={onStartVoice}
      />
    );
  }
  // На телефоне панель содержит только стикеры (эмодзи — на системной клавиатуре):
  // в контекстах без стикеров (обсуждение задачи/пересылка) пустую кнопку не показываем.
  if (mobile && stickersDisabled) return null;
  return (
    <MediaPickerButton
      onPickEmoji={onPickEmoji}
      onPickSticker={onPickSticker}
      closeOnStickerPick /* #288: стикер ушёл — панель закрыта, каретка в поле */
      finalFocusRef={finalFocusRef}
      stickersDisabled={stickersDisabled}
      onOpenChange={onOpenChange}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn('shrink-0 text-muted-foreground', align)}
        aria-label={mobile ? ui.chat.stickerTab : ui.chat.emoji}
        title={mobile ? ui.chat.stickerTab : ui.chat.emoji}
      >
        {mobile ? <Sticker strokeWidth={1.75} /> : <Smile strokeWidth={1.75} />}
      </Button>
    </MediaPickerButton>
  );
}
