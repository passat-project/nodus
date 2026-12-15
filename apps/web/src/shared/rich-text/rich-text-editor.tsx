import { lazy, Suspense, type ReactNode } from 'react';
import { Skeleton } from '@nodus/ui/components/skeleton';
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

/** Ленивая загрузка Tiptap-редактора (#1431): снимает ProseMirror/Tiptap со стартового чанка. */
const LazyRichTextEditor = lazy(() =>
  import('./rich-text-editor-impl.js').then((m) => ({ default: m.RichTextEditorImpl })),
);

/**
 * Готовый визуальный редактор расширенного Markdown для карточек и диалогов
 * (описание задачи, результат задачи, описание проекта; профиль `document`, #720).
 * Поддерживает тулбар, плавающую панель на выделении, `Ctrl/Cmd+Enter` и `Esc`.
 */
export function RichTextEditor(props: RichTextEditorProps) {
  return (
    <Suspense
      fallback={
        <Skeleton
          className={cn(
            'w-full rounded-lg border border-input',
            props.minHeightClass ?? 'min-h-[7rem]',
            props.className,
          )}
        />
      }
    >
      <LazyRichTextEditor {...props} />
    </Suspense>
  );
}
