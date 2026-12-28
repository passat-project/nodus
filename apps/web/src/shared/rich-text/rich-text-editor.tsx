import { lazy, Suspense, type ReactNode } from 'react';
import { cn } from '@nodus/ui/lib/utils';

export interface RichTextEditorProps {
  /** Текущее значение в расширенном Markdown Nodus. */
  value: string;
  /** Колбэк при изменении документа (возвращает канонический расширенный Markdown). */
  onChange: (markdown: string) => void;
  /** Плейсхолдер пустого редактора. */
  placeholder?: string;
  /** Автофокус при монтировании (для inline-правки в карточке). */
  autoFocus?: boolean;
  /** Колбэк быстрого сохранения по Ctrl/Cmd+Enter. */
  onSubmitShortcut?: () => void;
  /** Колбэк отмены по Escape. */
  onCancelShortcut?: () => void;
  /** Максимальная длина в символах Markdown (показывает индикатор при приближении/превышении). */
  maxLength?: number;
  /** Минимальная высота области ввода. */
  minHeightClass?: string;
  /** Тестовый идентификатор поля. */
  testId?: string;
  /** Доступная метка области редактирования. */
  ariaLabel?: string;
  /** Дополнительная нижняя полоса внутри рамки редактора (например, миниатюры прикреплённых файлов, #495). */
  footer?: ReactNode;
  className?: string;
}

/** Загружает ленивый чанк Tiptap-редактора (кешируется модульной системой браузера). */
function loadRichTextEditor() {
  return import('./rich-text-editor-impl.js').then((m) => ({ default: m.RichTextEditorImpl }));
}

/** Ленивая загрузка Tiptap-редактора (#1431): снимает ProseMirror/Tiptap со стартового чанка. */
const LazyRichTextEditor = lazy(loadRichTextEditor);

/** Прогрев чанка редактора по наведению/фокусу на кнопку создания (#1978):
 *  к моменту клика Tiptap уже в памяти, и панель инструментов появляется в первый же кадр. */
export function preloadRichTextEditor(): void {
  void loadRichTextEditor();
}

/** Статичный 1-в-1 по геометрии fallback редактора на время загрузки чанка (#1978):
 *  повторяет высоту полосы тулбара (`border-b + py-1 + h-7`), отступы/типографику
 *  области ввода (`px-3 py-2.5 text-[15px] leading-[1.55]`), плейсхолдер и `footer`,
 *  чтобы диалог создания не прыгал по высоте (`Δh = 0px`). */
export function RichTextEditorFallback({
  value,
  placeholder,
  minHeightClass = 'min-h-[7rem]',
  footer,
  className,
}: Pick<RichTextEditorProps, 'value' | 'placeholder' | 'minHeightClass' | 'footer' | 'className'>) {
  const hasValue = Boolean(value);
  return (
    <div
      data-slot="rich-text-fallback"
      className={cn('overflow-hidden rounded-lg border border-input bg-transparent', className)}
    >
      <div className="flex min-w-0 flex-nowrap items-center gap-0.5 border-b border-border bg-muted/40 px-2 py-1">
        <span className="h-7 w-full" aria-hidden />
      </div>
      <div className="max-h-[40vh] overflow-y-auto">
        <div className={cn('px-3 py-2.5 text-[15px] leading-[1.55]', minHeightClass)}>
          {hasValue ? (
            <span className="whitespace-pre-wrap text-foreground">{value}</span>
          ) : (
            <span className="text-muted-foreground/70">{placeholder || '\u00A0'}</span>
          )}
        </div>
      </div>
      {footer}
    </div>
  );
}

/**
 * Готовый визуальный редактор расширенного Markdown для карточек и диалогов
 * (описание задачи, результат задачи, описание проекта; профиль `document`, #720).
 * Поддерживает тулбар, плавающую панель на выделении, `Ctrl/Cmd+Enter` и `Esc`.
 */
export function RichTextEditor(props: RichTextEditorProps) {
  return (
    <Suspense
      fallback={
        <RichTextEditorFallback
          value={props.value}
          placeholder={props.placeholder}
          minHeightClass={props.minHeightClass}
          footer={props.footer}
          className={props.className}
        />
      }
    >
      <LazyRichTextEditor {...props} />
    </Suspense>
  );
}
