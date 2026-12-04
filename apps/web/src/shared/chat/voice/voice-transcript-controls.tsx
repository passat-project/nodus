import { ChevronUp, Loader2, RotateCw } from 'lucide-react';
import { ui, type VoiceTranscriptStatus } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Компактная SVG-пиктограмма «→A» (голос в текст, модель Telegram / Bitrix24).
 * Вынесена за пределы компонента как чистый статический глиф.
 */
function TranscribeGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 18 16"
      fill="none"
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
    >
      {/* Мини-стрелка перевода речи в текст слева */}
      <path
        d="M1.5 8.5h4.5m0 0-1.7-1.7M6 8.5l-1.7 1.7"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Геометрическая буква «A» справа */}
      <path
        d="M9.4 12.2 12.2 3.8h.6l2.8 8.4m-5.1-2.6h4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Пропсы кнопки-чипа транскрибации в верхней строке голосового пузыря. */
export interface VoiceTranscriptActionProps {
  /** Текущий статус расшифровки вложения. */
  status: VoiceTranscriptStatus | undefined;
  /** Текст расшифровки (пустая строка при `ready` означает тишину/шум). */
  text: string | null | undefined;
  /** Своё (исходящее) или чужое (входящее) сообщение — задаёт тональную пару. */
  mine: boolean;
  /** Раскрыт ли блок расшифровки под плеером. */
  expanded: boolean;
  /** Идентификатор DOM-панели расшифровки для `aria-controls`. */
  panelId: string;
  /** Переключатель раскрытия/сворачивания текста. */
  onToggle: () => void;
  /** Повторный запуск расшифровки при `failed`. */
  onRetry: () => void;
}

/**
 * Компактный контрол-чип справа от звуковой волны голосового сообщения (#1241):
 * - `none` / `undefined` → не рендерится (пузырь идентичен режиму без STT);
 * - `pending` → неинтерактивная пилюля со спиннером (резервирует место без скачка волны);
 * - `ready` с текстом → кнопка «→A» / «^» для плавного раскрытия текста внутри пузыря;
 * - `ready` с пустым текстом → не рендерится (статус «Речь не распознана» под волной);
 * - `failed` → кнопка повтора «↻».
 */
export function VoiceTranscriptAction({
  status,
  text,
  mine,
  expanded,
  panelId,
  onToggle,
  onRetry,
}: VoiceTranscriptActionProps) {
  const t = ui.chat.voiceTranscript;
  const hasText = typeof text === 'string' && text.trim().length > 0;

  if (!status || status === 'none') return null;
  if (status === 'ready' && !hasText) return null;

  const basePill =
    'flex h-7 min-w-8 shrink-0 items-center justify-center rounded-lg px-1.5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

  if (status === 'pending') {
    return (
      <span
        role="status"
        aria-label={t.pending}
        title={t.pending}
        className={cn(
          basePill,
          mine ? 'bg-bubble-out-accent/12 text-bubble-out-accent' : 'bg-info/10 text-info',
        )}
      >
        <Loader2 className="size-3.5 animate-spin" strokeWidth={2} />
      </span>
    );
  }

  if (status === 'failed') {
    return (
      <button
        type="button"
        onClick={onRetry}
        aria-label={t.retry}
        title={t.retry}
        className={cn(
          basePill,
          mine
            ? 'bg-bubble-out-accent/14 text-bubble-out-accent hover:bg-bubble-out-accent/22'
            : 'bg-destructive/12 text-destructive hover:bg-destructive/20',
        )}
      >
        <RotateCw className="size-3.5" strokeWidth={2} />
      </button>
    );
  }

  const label = expanded ? t.hide : t.show;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-controls={panelId}
      aria-label={label}
      title={label}
      className={cn(
        basePill,
        mine
          ? expanded
            ? 'bg-bubble-out-accent/22 text-bubble-out-accent hover:bg-bubble-out-accent/28'
            : 'bg-bubble-out-accent/14 text-bubble-out-accent hover:bg-bubble-out-accent/22'
          : expanded
            ? 'bg-info/20 text-info hover:bg-info/26'
            : 'bg-info/12 text-info hover:bg-info/20',
      )}
    >
      {expanded ? <ChevronUp className="size-4" strokeWidth={2} /> : <TranscribeGlyph />}
    </button>
  );
}

/** Пропсы компактной строки статуса расшифровки рядом с таймером под волной. */
export interface VoiceTranscriptStatusLineProps {
  /** Текущий статус расшифровки вложения. */
  status: VoiceTranscriptStatus | undefined;
  /** Текст расшифровки (пустой текст при `ready` показывает «Речь не распознана»). */
  text: string | null | undefined;
  /** Своё (исходящее) или чужое (входящее) сообщение. */
  mine: boolean;
  /** Повторный запуск расшифровки при `failed`. */
  onRetry: () => void;
}

/**
 * Компактная подпись статуса транскрибации в нижней строке плеера (#1241):
 * рендерится только когда пользователю нужен текстовый сигнал (`pending`,
 * пустой `ready`, или кликабельный повтор при `failed`).
 */
export function VoiceTranscriptStatusLine({
  status,
  text,
  mine,
  onRetry,
}: VoiceTranscriptStatusLineProps) {
  const t = ui.chat.voiceTranscript;
  const hasText = typeof text === 'string' && text.trim().length > 0;

  if (status === 'pending') {
    return (
      <span
        className={cn(
          'truncate font-sans text-[11px] leading-none',
          mine ? 'text-bubble-out-accent/85' : 'text-muted-foreground',
        )}
      >
        {t.pending}
      </span>
    );
  }

  if (status === 'ready' && !hasText) {
    return (
      <span
        className={cn(
          'truncate font-sans text-[11px] leading-none italic',
          mine ? 'text-bubble-out-accent/75' : 'text-muted-foreground',
        )}
      >
        {t.empty}
      </span>
    );
  }

  if (status === 'failed') {
    return (
      <button
        type="button"
        onClick={onRetry}
        className={cn(
          'truncate rounded-sm font-sans text-[11px] leading-none underline-offset-2 hover:underline',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          mine ? 'text-bubble-out-accent' : 'text-destructive',
        )}
      >
        {t.retry}
      </button>
    );
  }

  return null;
}
