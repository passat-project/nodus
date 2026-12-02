import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  ui,
  type KbAccessLevel,
  type KbAccessMode,
  type KbAccessSubjectKind,
  type KbProjectEditMode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

const t = ui.kb;

/** Черновик правила доступа к корпоративной базе знаний в форме настроек (#1208). */
export interface DraftKbAccessRule {
  subjectKind: KbAccessSubjectKind;
  subjectId: string;
  subjectLabel: string;
  level: KbAccessLevel;
}

export interface KbSpaceAccessSectionProps {
  isProject: boolean;
  readMode: KbAccessMode;
  editMode: KbAccessMode;
  projectEditMode: KbProjectEditMode;
  rules: readonly DraftKbAccessRule[];
  roles: readonly { id: string; name: string }[];
  departments: readonly { id: string; name: string; isActive: boolean }[];
  users: readonly { id: string; displayName: string }[];
  onReadModeChange: (value: KbAccessMode) => void;
  onEditModeChange: (value: KbAccessMode) => void;
  onProjectEditModeChange: (value: KbProjectEditMode) => void;
  onAddRule: (rule: DraftKbAccessRule) => void;
  onRemoveRule: (rule: DraftKbAccessRule) => void;
}

/**
 * Секция настройки прав доступа базы знаний в диалоге `KbSpaceDialog` (#1208):
 * для проектной базы — выбор круга редакторов, для корпоративной — матрица ролей,
 * подразделений (включая подотделы) и отдельных сотрудников.
 */
export function KbSpaceAccessSection({
  isProject,
  readMode,
  editMode,
  projectEditMode,
  rules,
  roles,
  departments,
  users,
  onReadModeChange,
  onEditModeChange,
  onProjectEditModeChange,
  onAddRule,
  onRemoveRule,
}: KbSpaceAccessSectionProps) {
  const [pickerLevel, setPickerLevel] = useState<KbAccessLevel>('read');
  const [pickerKind, setPickerKind] = useState<KbAccessSubjectKind>('role');
  const [pickerSubjectId, setPickerSubjectId] = useState('');

  const subjectOptions =
    pickerKind === 'role'
      ? roles.map((r) => ({ id: r.id, label: r.name }))
      : pickerKind === 'department'
        ? departments.filter((d) => d.isActive).map((d) => ({ id: d.id, label: d.name }))
        : users.map((u) => ({ id: u.id, label: u.displayName }));

  const handleAdd = () => {
    if (!pickerSubjectId) return;
    const found = subjectOptions.find((o) => o.id === pickerSubjectId);
    if (!found) return;
    onAddRule({
      subjectKind: pickerKind,
      subjectId: pickerSubjectId,
      subjectLabel: found.label,
      level: pickerLevel,
    });
    setPickerSubjectId('');
  };

  return (
    <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
      <div className="text-xs font-semibold text-foreground">{t.accessSectionTitle}</div>

      {isProject ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t.projectAccessHint}</p>
          <label className="block text-xs font-medium text-muted-foreground">
            {t.projectEditModeLabel}
          </label>
          <select
            value={projectEditMode}
            onChange={(event) => onProjectEditModeChange(event.target.value as KbProjectEditMode)}
            className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm"
          >
            <option value="participants">{t.projectEditParticipants}</option>
            <option value="managers">{t.projectEditManagers}</option>
          </select>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">{t.readModeLabel}</label>
              <select
                value={readMode}
                onChange={(event) => onReadModeChange(event.target.value as KbAccessMode)}
                className="h-9 w-full rounded-lg border border-input bg-card px-2 text-xs"
              >
                <option value="all">{t.accessModeAll}</option>
                <option value="restricted">{t.accessModeRestricted}</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">{t.editModeLabel}</label>
              <select
                value={editMode}
                onChange={(event) => onEditModeChange(event.target.value as KbAccessMode)}
                className="h-9 w-full rounded-lg border border-input bg-card px-2 text-xs"
              >
                <option value="restricted">{t.accessModeRestricted}</option>
                <option value="all">{t.accessModeAll}</option>
              </select>
            </div>
          </div>

          {readMode === 'restricted' || editMode === 'restricted' ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={pickerLevel}
                  onChange={(e) => setPickerLevel(e.target.value as KbAccessLevel)}
                  className="h-8 rounded-lg border border-input bg-card px-2 text-xs"
                >
                  <option value="read">{t.accessRulesRead}</option>
                  <option value="edit">{t.accessRulesEdit}</option>
                </select>
                <select
                  value={pickerKind}
                  onChange={(e) => {
                    setPickerKind(e.target.value as KbAccessSubjectKind);
                    setPickerSubjectId('');
                  }}
                  className="h-8 rounded-lg border border-input bg-card px-2 text-xs"
                >
                  <option value="role">{t.addRuleRole}</option>
                  <option value="department">{t.addRuleDepartment}</option>
                  <option value="user">{t.addRuleUser}</option>
                </select>
                <select
                  value={pickerSubjectId}
                  onChange={(e) => setPickerSubjectId(e.target.value)}
                  className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-card px-2 text-xs"
                >
                  <option value="">—</option>
                  {subjectOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-8"
                  onClick={handleAdd}
                >
                  +
                </Button>
              </div>

              {rules.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t.accessRulesEmpty}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {rules.map((rule) => (
                    <span
                      key={`${rule.subjectKind}:${rule.subjectId}:${rule.level}`}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-0.5 text-xs"
                    >
                      <span className="text-[10px] text-muted-foreground">
                        {rule.level === 'edit' ? t.accessRulesEdit : t.accessRulesRead}
                      </span>
                      <span>{rule.subjectLabel}</span>
                      <button
                        type="button"
                        aria-label={ui.common.remove}
                        onClick={() => onRemoveRule(rule)}
                        className="text-muted-foreground hover:text-danger"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
