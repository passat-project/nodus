import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { useDndContext, useDroppable } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import type { StageColor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { BOARD_COLUMN_CLASS } from './board-metrics.js';
import { liveBoardSortingStrategy } from '../../lib/board/board-sorting.js';
import { stageTone } from './stage-tone.js';

/** Стадия-колонка борда: минимум данных для шапки (имя + цвет тона). */
export interface BoardColumnStage {
  id: string;
  name: string;
  color: StageColor;
}

/**
 * Колонка канбана — общая оболочка борда (потребители: «Мой план» задач,
 * проектная доска): SortableContext карточек + drop-зона стадии (useDroppable,
 * id = stage.id — пустая колонка принимает перенос) + шапка (цветной чип
 * стадии на токенах темы + счётчик + слоты действий) + скролл-зона с
 * sentinel-подгрузкой следующих страниц. Контент карточек — children
 * (render-проп потребителя). CRUD колонки (меню, переименование) — слоты:
 * у проектной доски колоночного CRUD нет (стадии правятся в редакторе схем).
 * Наведение переноса — подсветка плоскостью (over === колонка ИЛИ over ∈ её
 * карточки: collision резолвит over в карточку, не в колонку).
 */
export function BoardColumn({
  stage,
  count,
  total,
  cardIds,
  hasNext,
  loadingMore,
  onLoadMore,
  chipOverride,
  headerHint,
  headerActions,
  quickAdd,
  emptyLabel,
  dropLabel,
  dropDisabled = false,
  children,
}: {
  stage: BoardColumnStage;
  count: number;
  /** Общий счётчик без фильтра: при активном фильтре шапка — «n из m». */
  total?: number;
  cardIds: string[];
  hasNext: boolean;
  loadingMore: boolean;
  onLoadMore: (stageId: string) => void;
  /** Замена чипа стадии (инлайн-инпут переименования потребителя). */
  chipOverride?: ReactNode;
  /** Тихая подпись-подсказка в шапке справа от счётчика (например, «За последние 14 дн.»). */
  headerHint?: string;
  /** Слот действий шапки справа (меню «⋯» потребителя). */
  headerActions?: ReactNode;
  /** Быстрое создание карточки: плюсик в шапке + инлайн-инпут в топе зоны. */
  quickAdd?: {
    placeholder: string;
    addButtonLabel: string;
    /** Ограничение длины заголовка в инлайн-инпуте (#1969). */
    maxLength?: number;
    /** Возврат `false` (или отклонённый промис) сохраняет введённый текст в инпуте при ошибке (#1969). */
    onCreate: (stageId: string, title: string) => void | boolean | Promise<boolean | void>;
  };
  emptyLabel: string;
  dropLabel: string;
  /** Колонка недоступна для сброса текущей перетаскиваемой карточки — приглушается. */
  dropDisabled?: boolean;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id, disabled: dropDisabled });
  const { over } = useDndContext();
  const overInColumn =
    !dropDisabled && (isOver || (over !== null && cardIds.includes(String(over.id))));
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const [addingCard, setAddingCard] = useState(false);
  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [draftError, setDraftError] = useState(false);
  const tone = stageTone[stage.color];

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || !hasNext || loadingMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadMore(stage.id);
      },
      { root },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasNext, loadingMore, onLoadMore, stage.id]);

  /** Отправляет черновик быстрого создания; при отказе (`false`/исключение) оставляет текст в инпуте (#1969). */
  async function commitDraft(source: 'enter' | 'blur') {
    if (submittingRef.current) return;
    const title = draft.trim();
    if (!title || !quickAdd) {
      setAddingCard(false);
      setDraft('');
      setDraftError(false);
      return;
    }
    // После ошибки не шлём повторно тот же падающий запрос на потерю фокуса — сохраняем текст для правки.
    if (source === 'blur' && draftError) return;
    submittingRef.current = true;
    setSubmitting(true);
    setDraftError(false);
    try {
      const outcome = await quickAdd.onCreate(stage.id, title);
      if (outcome === false) {
        setDraftError(true);
        requestAnimationFrame(() => inputRef.current?.focus());
        return;
      }
      setAddingCard(false);
      setDraft('');
      setDraftError(false);
    } catch {
      setDraftError(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section
      ref={setNodeRef}
      data-board-col=""
      data-stage-color={stage.color}
      aria-label={stage.name}
      className={cn(
        'board-column-well flex h-full flex-col !px-0 transition-[background-color,opacity,filter]',
        BOARD_COLUMN_CLASS,
        // Взаимоисключающе: `.board-col-*` в собранном CSS идёт после `.bg-accent/25`
        // с той же специфичностью и перебил бы подсветку drop-зоны при DnD (#1566).
        overInColumn ? 'bg-accent/25' : tone.tint,
        dropDisabled && 'pointer-events-none opacity-40 grayscale',
      )}
    >
      {/* Фиксированная высота шапки (h-7 shrink-0): наличие/отсутствие кнопки «+»
          и скроллбара не сдвигает верхнюю границу первой карточки между колонками. */}
      <header className="group mb-1 flex h-7 shrink-0 items-center gap-1.5 px-[8.5px]">
        {chipOverride ?? (
          <span
            className={cn(
              'inline-flex h-[1.2rem] max-w-full items-center gap-1 rounded-md border px-1.5 optical-center text-label-sm font-semibold tracking-wide uppercase select-none',
              tone.chip,
            )}
          >
            <span aria-hidden className={cn('size-[0.3rem] shrink-0 rounded-full', tone.dot)} />
            <span className="truncate">{stage.name}</span>
          </span>
        )}
        <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums optical-center">
          {total !== undefined && total !== count ? `${count} ${ui.common.of} ${total}` : count}
        </span>
        {headerHint ? (
          <span className="truncate text-[11px] text-muted-foreground/70 optical-center">
            · {headerHint}
          </span>
        ) : null}
        {quickAdd ? (
          <button
            type="button"
            aria-label={quickAdd.addButtonLabel}
            title={quickAdd.addButtonLabel}
            onClick={() => setAddingCard(true)}
            className="ml-auto shrink-0 rounded-md p-1 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100"
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
          </button>
        ) : null}
        {headerActions}
      </header>
      <SortableContext items={cardIds} strategy={liveBoardSortingStrategy}>
        <div
          ref={scrollRef}
          data-board-col-scroll=""
          className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-[8.5px] pt-1.5 pb-2"
        >
          {addingCard && quickAdd ? (
            <input
              ref={inputRef}
              autoFocus
              value={draft}
              maxLength={quickAdd.maxLength}
              disabled={submitting}
              aria-invalid={draftError || undefined}
              onChange={(e) => {
                setDraft(e.target.value);
                if (draftError) setDraftError(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitDraft('enter');
                }
                if (e.key === 'Escape') {
                  // Быстрое добавление гасит Esc само: доска под ним не
                  // закрывается (канон инлайн-редакторов).
                  e.preventDefault();
                  e.stopPropagation();
                  if (!submittingRef.current) {
                    setAddingCard(false);
                    setDraft('');
                    setDraftError(false);
                  }
                }
              }}
              onBlur={() => {
                void commitDraft('blur');
              }}
              placeholder={quickAdd.placeholder}
              className={cn(
                'h-7 shrink-0 select-text rounded-lg border bg-card px-2 text-xs outline-none',
                draftError ? 'border-danger focus:border-danger' : 'border-input focus:border-ring',
                submitting && 'opacity-70',
              )}
            />
          ) : null}
          {children}
          {/* Пустота — по ОТРИСОВАННЫМ карточкам, не только по счётчику:
              счётчик стадий догоняет перенос позже ленты, и заглушка
              висела под только что брошенной карточкой (приёмка #322). */}
          {count === 0 && cardIds.length === 0 && !loadingMore ? (
            <span className="rounded-md border border-dashed border-border px-2 py-4 text-center text-label-sm text-muted-foreground/70">
              {overInColumn ? dropLabel : emptyLabel}
            </span>
          ) : null}
          {hasNext ? (
            <div ref={sentinelRef} className="flex justify-center py-1">
              {loadingMore ? <Skeleton className="h-8 w-full" /> : <span className="h-1" />}
            </div>
          ) : null}
        </div>
      </SortableContext>
    </section>
  );
}
