import { lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react';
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

type EditorModule = { default: ComponentType<RichTextEditorProps> };

/** Синхронный кэш загруженного компонента редактора (#1978): после фонового прогрева
 *  новый экземпляр `RichTextEditor` берёт `loadedEditor` синхронно без `<Suspense>`-промаргивания. */
let loadedEditor: ComponentType<RichTextEditorProps> | undefined;
let pendingEditor: Promise<EditorModule> | undefined;
let lazyEditor: ComponentType<RichTextEditorProps> | undefined;

/** Загружает ленивый чанк Tiptap-редактора; при ошибке сбрасывает `pendingEditor` и `lazyEditor`
 *  для повторной попытки при следующем монтировании (текущий `React.lazy` пробросит ошибку в `ErrorBoundary`). */
function loadRichTextEditor(): Promise<EditorModule> {
  pendingEditor ??= import('./rich-text-editor-impl.js').then(
    (m) => {
      loadedEditor = m.RichTextEditorImpl;
      return { default: m.RichTextEditorImpl };
    },
    (error: unknown) => {
      pendingEditor = undefined;
      lazyEditor = undefined;
      throw error;
    },
  );
  return pendingEditor;
}

/** Безопасная предзагрузка чанка редактора для фонового конвейера `module-warmup.ts` (#1978):
 *  вызывается под `withBackgroundPreload`, заполняет синхронный кэш `loadedEditor`, ошибки глотает. */
export function preloadRichTextEditor(): Promise<void> {
  return loadRichTextEditor().then(
    () => undefined,
    () => undefined,
  );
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
  // Фиксируем тип рендер-компонента один раз на экземпляр (#1978):
  // - после прогрева сразу `loadedEditor` (синхронно, без `<Suspense>`-промаргивания);
  // - при холодном старте — `React.lazy` (стабильное дерево без перемонтирования и честный проброс
  //   ошибки загрузки чанка в `ErrorBoundary` без бесконечного цикла).
  const [EditorComponent] = useState<ComponentType<RichTextEditorProps>>(() => {
    if (loadedEditor) return loadedEditor;
    lazyEditor ??= lazy(loadRichTextEditor);
    return lazyEditor;
  });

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
      <EditorComponent {...props} />
    </Suspense>
  );
}
