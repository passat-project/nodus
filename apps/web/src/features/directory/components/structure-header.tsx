import { UserPlus } from 'lucide-react';
import type { DepartmentNode, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { FrameSettingsButton } from '../../../shared/ui/type-card-frame.js';
import { uiPx } from '../../../shared/ui/ui-scale.js';
import { COMPACT_THRESHOLD, PANEL_RESERVE } from '../lib/structure-header-geometry.js';
import { StructureSearch } from './structure-search.js';

/**
 * Шапка вкладки «Структура» (#768, вердикты владельца 12–13.11.2026):
 * заголовок со штатом, primary «Пригласить» слева (только администратор),
 * поиск по отделам и сотрудникам (по ширине — как в «Списке»), справа
 * шестерёнка «Настройки сотрудников» (#1151) — тот же калибр
 * `FrameSettingsButton`, что у настроек типа в «Процессах». Панель постоянна,
 * поэтому шапка всегда резервирует её ширину CSS-классом `pr-80`
 * (20rem = `w-80` панели) — резерв и панель не могут разъехаться. Пороги
 * компактности считаются по ДОСТУПНОЙ ширине (страница минус панель).
 */
export function StructureHeader({
  staffCount,
  rowWidth,
  canManage,
  settingsInPanel = false,
  roots,
  users,
  onInvite,
  onOpenSettings,
  onPickDepartment,
  onPickEmployee,
}: {
  staffCount: number;
  rowWidth: number;
  canManage: boolean;
  /** На тесной шапке шестерёнка уже переехала в шапку открытой панели. */
  settingsInPanel?: boolean;
  roots: DepartmentNode[];
  users: readonly UserListItem[];
  onInvite: () => void;
  onOpenSettings: () => void;
  onPickDepartment: (id: string) => void;
  onPickEmployee: (user: UserListItem) => void;
}) {
  // Доступная шапке ширина: страница минус постоянная панель. Пороги — от
  // неё, а не от ширины страницы: текстовая кнопка «Пригласить» должна
  // сжиматься ДО того, как инструменты уедут под панель.
  const available = rowWidth > 0 ? rowWidth - PANEL_RESERVE : 0;
  const compact = rowWidth > 0 && available < COMPACT_THRESHOLD;
  // Совсем узкая шапка: «Пригласить» остаётся primary, но иконкой с
  // подписью для чтения с экрана — текстовая кнопка выталкивала поиск.
  const narrow = rowWidth > 0 && available < uiPx(340);
  // На тесной шапке шестерёнку не рисуем, только если её место уже заняла
  // шапка открытой панели (страница передаёт флаг). Без панели (дерево
  // грузится/ошибка/пусто) вход остаётся здесь — не пропадает.
  const settingsInHeader = !settingsInPanel;

  return (
    <div className={cn('flex h-14 shrink-0 items-center pr-80 pl-6', compact ? 'gap-2' : 'gap-3')}>
      <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
        {ui.employees.title}
        <span className="ml-2 align-middle font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
          {staffCount}
        </span>
      </h1>
      {canManage && (
        <Button
          className="shrink-0"
          size={narrow ? 'icon' : 'default'}
          aria-label={ui.employees.invite}
          title={ui.employees.invite}
          onClick={onInvite}
        >
          <UserPlus data-icon={narrow ? undefined : 'inline-start'} />
          {narrow ? null : ui.employees.invite}
        </Button>
      )}
      <StructureSearch
        compact={compact}
        roots={roots}
        users={users}
        onPickDepartment={onPickDepartment}
        onPickEmployee={onPickEmployee}
      />
      <span className="flex-1" />
      {settingsInHeader ? (
        <FrameSettingsButton label={ui.employees.settingsTitle} onClick={onOpenSettings} />
      ) : null}
    </div>
  );
}
