import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { BuilderCanvas } from './builder-canvas.js';
import type { FormBuilderHost } from './builder-host.js';
import type { BuilderValue } from './builder-model.js';
import { BuilderAlsoLocks } from './builder-locks.js';
import { BuilderTray } from './builder-side.js';

const b = ui.forms.builder;

/**
 * Лист окна в натуральную величину — поверхность НАСТОЯЩЕГО окна
 * (`bg-popover` с кольцом), каким его увидит сотрудник. Не `bg-background`:
 * в тёмной теме лист оказывался на две ступени темнее окна («супер чёрный»,
 * вердикт владельца). Ширина ограничена `max-w-2xl` — самое широкое
 * настоящее окно: на широкой раме лист не раздувается шире окна, которое
 * показывает сотруднику.
 *
 * `fill` — вкладка «Форма создания» (ревизия 27.11): лист занимает остаток
 * высоты вкладки, а прокрутка — ОДНА на весь лист, как в настоящем окне
 * сотрудника: системные строки и поля едут вместе (вердикт владельца
 * 27.11: «мы должны видеть форму точно так же, как её увидит пользователь,
 * все поля прокручиваются»). Без `fill` — лист по содержимому, как в окне
 * перехода.
 */
export function BuilderSheet<X>({
  host,
  value,
  onChange,
  readOnly,
  focusKey,
  fill = false,
  wide = false,
}: {
  host: FormBuilderHost<X>;
  value: BuilderValue<X>;
  onChange: (next: BuilderValue<X>) => void;
  readOnly: boolean;
  focusKey?: string | null;
  fill?: boolean;
  wide?: boolean;
}) {
  const canvas = (
    <BuilderCanvas
      value={value}
      host={host}
      readOnly={readOnly}
      focusKey={focusKey}
      onChange={onChange}
    />
  );
  if (fill) {
    return (
      <div
        className={cn(
          'mx-auto flex min-h-0 w-full min-w-0 flex-col overflow-hidden rounded-xl bg-popover ring-1 ring-foreground/10',
          wide ? 'max-w-4xl' : 'max-w-2xl',
        )}
      >
        <div className="min-h-0 flex-1 scroll-fade-y overflow-y-auto px-6 pt-6 pb-6">
          {host.fixedTop}
          <div className="pt-3">{canvas}</div>
          {host.footer}
        </div>
      </div>
    );
  }
  return (
    <div className="flex w-full max-w-2xl min-w-0 flex-col gap-3 rounded-xl bg-popover p-6 ring-1 ring-foreground/10">
      {host.fixedTop}
      {canvas}
      {host.footer}
    </div>
  );
}

/**
 * Тело редактора окна ввода в окне перехода (#496, В8): лист, лоток полей
 * «Добавить в окно» и «Закрепить также» — без оболочки. Окно перехода
 * держит черновик до «Готово»; вкладка «Форма создания» рисует тот же лист
 * через `BuilderSheet` и `BuilderRail`, без черновика (правки — сразу в
 * документ).
 */
export function FormBuilderBody<X>({
  host,
  value,
  onChange,
  readOnly,
  focusKey,
}: {
  host: FormBuilderHost<X>;
  value: BuilderValue<X>;
  onChange: (next: BuilderValue<X>) => void;
  readOnly: boolean;
  /** Ключ поля, чьи настройки открыть сразу (пришли из проблемы). */
  focusKey?: string | null;
}) {
  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <BuilderSheet
        host={host}
        value={value}
        onChange={onChange}
        readOnly={readOnly}
        focusKey={focusKey}
      />
      {readOnly ? null : <BuilderTray value={value} host={host} onChange={onChange} />}
      {host.lockMode ? (
        <BuilderAlsoLocks value={value} host={host} readOnly={readOnly} onChange={onChange} />
      ) : null}
    </div>
  );
}

/** Строка-подводка редактора: название окна, доп. контролы справа и строка состояния под ним. */
export function BuilderLead({
  title,
  note,
  right,
}: {
  title: string;
  note: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-base font-semibold">{title}</span>
        <p className="text-xs text-muted-foreground">{note}</p>
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  );
}

/** Подводка редактора по его состоянию: просмотр, несохранённое, обычная. */
export function builderLeadNote({ readOnly, unsaved }: { readOnly: boolean; unsaved?: boolean }) {
  return readOnly ? b.readOnly : unsaved ? b.unsaved : b.lead;
}

/** Лист, пока грузятся определения атрибутов: без него поля на миг читались
 *  бы как «Атрибут удалён» (хост не знает их названий). */
export function FormBuilderSkeleton() {
  return (
    <div aria-busy className="mx-auto w-full min-w-0 max-w-2xl">
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

/**
 * Каркас вкладки «Форма создания» (ревизия 27.11, заход 2 — вердикт
 * владельца): лист окна по центру на всю высоту вкладки, а палитра полей —
 * СПРАВА, отдельной панелью в грамматике панели настройки узла процесса
 * (`EditorPanel`/`SidePanel`: шапка `h-14`, `border-l`, фон `bg-card`,
 * ширина 384, своя прокрутка) — «чтобы всё было однообразно в одном стиле».
 * За кнопками не нужно никуда лезть: панель всегда на месте. Узкая рама
 * (меньше 56rem содержимого — карточка стека на 1280–1600) оставляет
 * основной лист окна СВЕРХУ, а палитру полей убирает вниз (`border-t`,
 * со своей прокруткой): форма всегда на первом месте и не сжимается в полоску.
 */
export function FormTabLayout({
  lead,
  notice,
  rail,
  wide = false,
  children,
}: {
  lead: ReactNode;
  notice?: ReactNode;
  /** Панель полей справа (на узком экране — снизу); `null` — панели нет. */
  rail?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    // @container — на внешней обёртке, адаптив — на ВНУТРЕННЕЙ: правила
    // контейнерного запроса действуют только на потомков, на самом элементе
    // с `@container` они мертвы (gotcha #497).
    <div className="@container/form flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @min-[56rem]/form:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-6 pt-4 pb-6">
          <div
            className={cn(
              'mx-auto flex w-full shrink-0 flex-col gap-2',
              wide ? 'max-w-4xl' : 'max-w-2xl',
            )}
          >
            {lead}
            {notice}
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col pt-3">{children}</div>
        </div>
        {rail ? (
          <aside className="flex max-h-[38%] w-full shrink-0 flex-col overflow-hidden border-t border-border bg-card @min-[56rem]/form:max-h-none @min-[56rem]/form:w-[384px] @min-[56rem]/form:border-t-0 @min-[56rem]/form:border-l">
            {rail}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
