import { useRef, useState } from 'react';
import type { ProjectRoleSource, ProjectTypeRole } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { X } from 'lucide-react';

import { DepartmentPickerField } from '../../../../shared/ui/department-picker-field.js';
import { ModeChoices, PanelField, SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';
import { PeopleField } from '../../../../shared/ui/people-field.js';
import {
  useCreateProjectTypeRole,
  useUpdateProjectTypeRole,
} from '../../api/project-type-roles.js';

type SourceKind = ProjectRoleSource['kind'];

/** Порядок вариантов источника значения по умолчанию роли проекта. */
const SOURCE_KINDS: readonly SourceKind[] = [
  'none',
  'department_head',
  'user',
  'present_in_department',
];

/**
 * Диалог создания или редактирования именованной роли типа проекта (#38 п.13):
 * статичная высота тела формы (постоянный слот под выбор подразделения/сотрудника),
 * чтобы крестик закрытия и кнопки футера не прыгали при переключении источника.
 */
export function ProjectTypeRoleDialog({
  typeId,
  role,
  onClose,
}: {
  typeId: string;
  /** Если передано — редактирование существующей роли; иначе создание новой. */
  role: ProjectTypeRole | null;
  onClose: () => void;
}) {
  const s = ui.projectScheme.roles;
  const createRole = useCreateProjectTypeRole(typeId);
  const updateRole = useUpdateProjectTypeRole(typeId);

  const [name, setName] = useState(role?.name ?? '');
  const [sourceKind, setSourceKind] = useState<SourceKind>(role?.source.kind ?? 'none');
  const [departmentId, setDepartmentId] = useState<string>(
    role && (role.source.kind === 'department_head' || role.source.kind === 'present_in_department')
      ? role.source.departmentId
      : '',
  );
  const [userId, setUserId] = useState<string>(
    role && role.source.kind === 'user' ? role.source.userId : '',
  );
  const [showInForm, setShowInForm] = useState(role?.showInForm ?? true);
  const submittingRef = useRef(false);

  const pending = createRole.isPending || updateRole.isPending;

  const sourceReady =
    sourceKind === 'none' ||
    (sourceKind === 'user' && userId.length > 0) ||
    ((sourceKind === 'department_head' || sourceKind === 'present_in_department') &&
      departmentId.length > 0);
  const canSubmit = name.trim().length > 0 && sourceReady && !pending;

  /** Собирает валидный `ProjectRoleSource` из состояния формы. */
  function buildSource(): ProjectRoleSource {
    if (sourceKind === 'department_head') return { kind: 'department_head', departmentId };
    if (sourceKind === 'present_in_department') {
      return { kind: 'present_in_department', departmentId };
    }
    if (sourceKind === 'user') return { kind: 'user', userId };
    return { kind: 'none' };
  }

  /** Отправляет создание или обновление роли (с синхронной защитой от двойного клика). */
  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    const trimmed = name.trim();
    const source = buildSource();
    const callbacks = {
      onSuccess: onClose,
      onSettled: () => {
        submittingRef.current = false;
      },
    };
    if (role) {
      updateRole.mutate(
        { roleId: role.id, body: { name: trimmed, source, showInForm } },
        callbacks,
      );
      return;
    }
    createRole.mutate({ name: trimmed, source, showInForm }, callbacks);
  }

  return (
    <Dialog open onOpenChange={(next) => !next && !pending && onClose()}>
      <DialogContent
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        className="flex sm:max-w-[520px] flex-col gap-4"
      >
        <DialogHeader className="flex-row items-center justify-between gap-2 space-y-0">
          <DialogTitle className="text-base font-semibold">
            {role ? s.editRole : s.newRole}
          </DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={ui.common.close}
            onClick={onClose}
            disabled={pending}
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <PanelField label={s.roleName}>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={s.roleNamePlaceholder}
              maxLength={120}
              disabled={pending}
              autoFocus
            />
          </PanelField>

          <PanelField label={s.sourceLabel}>
            <ModeChoices
              value={sourceKind}
              disabled={pending}
              ariaLabel={s.sourceLabel}
              options={SOURCE_KINDS.map((kind) => ({
                value: kind,
                label: s.sources[kind],
                hint: s.sourceHints[kind],
              }))}
              onChange={setSourceKind}
            />
          </PanelField>

          {/* Статичный по высоте слот выбора значения источника (`Δh = 0px` при переключении опций). */}
          <div className="min-h-[62px]">
            {sourceKind === 'department_head' || sourceKind === 'present_in_department' ? (
              <PanelField label={s.departmentPlaceholder}>
                <DepartmentPickerField
                  value={departmentId || null}
                  placeholder={s.departmentPlaceholder}
                  ariaLabel={s.departmentPlaceholder}
                  disabled={pending}
                  onChange={setDepartmentId}
                />
              </PanelField>
            ) : sourceKind === 'user' ? (
              <PanelField label={s.userPlaceholder}>
                <PeopleField
                  selectedIds={userId ? [userId] : []}
                  placeholder={s.userPlaceholder}
                  ariaLabel={s.userPlaceholder}
                  disabled={pending}
                  onToggle={(nextId) => setUserId(nextId === userId ? '' : nextId)}
                />
              </PanelField>
            ) : (
              <PanelField label={s.sourceValueLabel}>
                <div className="flex h-8 items-center rounded-lg bg-muted/40 px-2.5 text-xs text-muted-foreground">
                  {s.sourceNoneValueHint}
                </div>
              </PanelField>
            )}
          </div>

          <SwitchRow
            title={s.showInForm}
            checked={showInForm}
            disabled={pending}
            onChange={setShowInForm}
          />

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              {ui.common.cancel}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {role ? ui.common.save : ui.common.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
