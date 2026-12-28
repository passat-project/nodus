import { Check, Folder } from 'lucide-react';
import type { DashboardGlobalFilterConfig, ProjectColor } from '@nodus/contracts';

import { PersonAvatar } from '../../ui/person-avatar.js';
import { ProjectIdentityIcon } from '../../ui/project-identity-icon.js';

/** Элемент списка выбора для глобального фильтра отчёта (#1939). */
export interface GlobalFilterOption {
  readonly value: string;
  readonly label: string;
  /** Короткая подпись в чипе (например, ФИО без отчества). */
  readonly chipLabel?: string;
  /** Дополнительные слова для поиска (код проекта, отчество, должность). */
  readonly searchText?: string;
  /** Код проекта для моноширинного префикса в списке. */
  readonly code?: string | null;
  /** Цвет иконки проекта. */
  readonly color?: ProjectColor | null;
  /** Ссылка на аватар сотрудника (`null` — инициалы). */
  readonly avatarUrl?: string | null;
  /** Подпись второй строкой (должность сотрудника). */
  readonly subtitle?: string | null;
  /** Глубина подразделения в иерархии оргструктуры. */
  readonly depth?: number;
}

/** Формирует подсказку (`title`) для пункта списка с учётом кода проекта. */
export function optionTooltip(option: GlobalFilterOption): string {
  return option.code ? `${option.code} — ${option.label}` : option.label;
}

/**
 * Однострочное содержимое пункта списка глобального фильтра (#1939):
 * - сотрудник: аватар + имя без отчества + должность;
 * - проект: цветная плитка + моноширинный код + название в одну строку;
 * - подразделение: иерархический отступ по глубине дерева (при пустом поиске);
 * - портфель и остальные справочники: аккуратная однострочная подпись с `title`.
 */
export function GlobalFilterOptionContent({
  dimension,
  option,
  selected,
  hasSearchQuery,
}: {
  dimension: DashboardGlobalFilterConfig['dimension'];
  option: GlobalFilterOption;
  selected: boolean;
  hasSearchQuery: boolean;
}) {
  const tooltip = optionTooltip(option);
  const checkMark = selected ? (
    <Check className="size-[0.8rem] shrink-0 text-primary" strokeWidth={2} aria-hidden />
  ) : null;

  if (dimension === 'userId') {
    return (
      <>
        <PersonAvatar
          name={option.label}
          avatarUrl={option.avatarUrl ?? null}
          className="size-6 shrink-0"
        />
        <span className="min-w-0 flex-1" title={option.label}>
          <span className="block truncate">{option.chipLabel ?? option.label}</span>
          {option.subtitle ? (
            <span className="block truncate text-label-sm text-muted-foreground">
              {option.subtitle}
            </span>
          ) : null}
        </span>
        {checkMark}
      </>
    );
  }

  if (dimension === 'projectId') {
    return (
      <>
        <ProjectIdentityIcon color={option.color ?? 'blue'} className="size-[1.2rem] shrink-0" />
        <span className="min-w-0 flex-1 truncate" title={tooltip}>
          {option.code ? (
            <span className="font-mono text-label-sm text-muted-foreground">{option.code}</span>
          ) : null}
          {option.code ? ' ' : null}
          {option.label}
        </span>
        {checkMark}
      </>
    );
  }

  if (dimension === 'departmentId') {
    const indent = !hasSearchQuery && option.depth ? option.depth * 12 : 0;
    return (
      <>
        <span
          className="min-w-0 flex-1 truncate"
          style={indent > 0 ? { paddingLeft: `${indent}px` } : undefined}
          title={option.label}
        >
          {option.label}
        </span>
        {checkMark}
      </>
    );
  }

  if (dimension === 'portfolioId') {
    return (
      <>
        <Folder
          className="size-[0.8rem] shrink-0 text-muted-foreground"
          strokeWidth={1.75}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate" title={option.label}>
          {option.label}
        </span>
        {checkMark}
      </>
    );
  }

  return (
    <>
      <span className="min-w-0 flex-1 truncate" title={tooltip}>
        {option.label}
      </span>
      {checkMark}
    </>
  );
}
