import { useRef, useState } from 'react';
import type { ProjectRoleSource, ProjectTypeRole } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { Switch } from '@nodus/ui/components/switch';
import { X } from 'lucide-react';

import { DepartmentPickerField } from '../../../../shared/ui/department-picker-field.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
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
 * Диалог создания или редактирования именованной роли типа проекта (#38 п.13).
 * Роль является атрибутом проекта типа «Сотрудник» с живым источником по умолчанию.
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
        className="flex max-w-[520px] flex-col gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="flex-row items-center justify-between gap-2 space-y-0 border-b border-border px-5 py-3.5">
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

        <form onSubmit={handleSubmit} className="flex flex-col gap-4 p-5">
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
            <div className="flex flex-col gap-1.5">
              {SOURCE_KINDS.map((kind) => {
                const active = sourceKind === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    disabled={pending}
                    onClick={() => setSourceKind(kind)}
                    className={
                      active
                        ? 'flex flex-col gap-0.5 rounded-lg border border-primary bg-primary/8 px-3 py-2 text-left transition-colors'
                        : 'flex flex-col gap-0.5 rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:bg-accent/50'
                    }
                  >
                    <span className="text-sm font-medium text-foreground">{s.sources[kind]}</span>
                    <span className="text-xs text-muted-foreground">{s.sourceHints[kind]}</span>
                  </button>
                );
              })}
            </div>
          </PanelField>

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
          ) : null}

          {sourceKind === 'user' ? (
            <PanelField label={s.userPlaceholder}>
              <PeopleField
                selectedIds={userId ? [userId] : []}
                placeholder={s.userPlaceholder}
                ariaLabel={s.userPlaceholder}
                disabled={pending}
                onToggle={(nextId) => setUserId(nextId === userId ? '' : nextId)}
              />
            </PanelField>
          ) : null}

          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
            <span className="text-sm text-foreground">{s.showInForm}</span>
            <Switch
              checked={showInForm}
              onCheckedChange={setShowInForm}
              disabled={pending}
              aria-label={s.showInForm}
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              {ui.common.cancel}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {role ? ui.common.save : ui.common.create}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
