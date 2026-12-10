import { useState } from 'react';
import { Briefcase } from 'lucide-react';
import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { usePositions } from '../../../shared/api/positions.js';
import { SettingsSplitDialog } from '../../../shared/ui/settings-split-dialog.js';
import { PositionsSettingsSection } from './positions-settings-section.js';

type Section = 'positions';

/**
 * «Настройки сотрудников» (#1151) — единый вход-шестерёнка в шапке правой
 * панели (или в шапке «Структуры», когда панели нет) и окно по грамматике
 * «Процессов»: слева разделы, справа один активный.
 * Первый раздел — «Должности»; каркас готов под следующие настройки. Размер —
 * как у настроек типа в «Автоматизации»: 48rem ширина, фиксированная высота
 * 34rem (680 при масштабе 1.25); таблица должностей скроллится внутри (`fill`),
 * панель отдела за окном остаётся (модалка её не заменяет).
 */
export function EmployeeSettingsDialog({
  users,
  canManage,
  onClose,
}: {
  users: readonly UserListItem[];
  canManage: boolean;
  onClose: () => void;
}) {
  const [active, setActive] = useState<Section>('positions');
  const positions = usePositions('management').data ?? [];
  return (
    <SettingsSplitDialog
      title={ui.employees.settingsTitle}
      size="fixed"
      contentMode="fill"
      sectionsLabel={ui.common.sections}
      sections={[
        {
          id: 'positions',
          label: ui.employees.positions,
          icon: Briefcase,
          badge: positions.length || undefined,
        },
      ]}
      active={active}
      onActivate={(id) => setActive(id as Section)}
      onClose={onClose}
    >
      {active === 'positions' ? (
        <PositionsSettingsSection users={users} canManage={canManage} />
      ) : null}
    </SettingsSplitDialog>
  );
}
