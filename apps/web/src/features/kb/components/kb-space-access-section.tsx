import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  ui,
  type KbAccessLevel,
  type KbAccessMode,
  type KbAccessSubjectKind,
  type KbProjectEditMode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

const t = ui.kb;

/** Черновик правила доступа к корпоративной базе знаний в форме настроек (#1208). */
export interface DraftKbAccessRule {
  subjectKind: KbAccessSubjectKind;
  subjectId: string;
  subjectLabel: string;
  level: KbAccessLevel;
}

/** Параметры секции прав доступа базы знаний (`KbSpaceAccessSection`). */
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
 * подразделений (включая подотделы) и отдельных сотрудников через фирменные `Select`.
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

  /** Добавляет выбранное правило доступа в черновик списка и очищает выбранный субъект. */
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
    <div className="space-y-3.5 rounded-xl border border-border bg-muted/30 p-4">
      <div className="text-xs font-semibold text-foreground">{t.accessSectionTitle}</div>

      {isProject ? (
        <div className="space-y-2">
          <p className="text-xs leading-relaxed text-muted-foreground">{t.projectAccessHint}</p>
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted-foreground">
              {t.projectEditModeLabel}
            </span>
            <Select
              value={projectEditMode}
              onValueChange={(value) => onProjectEditModeChange(value as KbProjectEditMode)}
            >
              <SelectTrigger aria-label={t.projectEditModeLabel} className="h-8 w-full bg-card">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="participants">{t.projectEditParticipants}</SelectItem>
                <SelectItem value="managers">{t.projectEditManagers}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      ) : (
        <div className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">
                {t.readModeLabel}
              </span>
              <Select
                value={readMode}
                onValueChange={(value) => onReadModeChange(value as KbAccessMode)}
              >
                <SelectTrigger aria-label={t.readModeLabel} className="h-8 w-full bg-card">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="all">{t.accessModeAll}</SelectItem>
                  <SelectItem value="restricted">{t.accessModeRestricted}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">
                {t.editModeLabel}
              </span>
              <Select
                value={editMode}
                onValueChange={(value) => onEditModeChange(value as KbAccessMode)}
              >
                <SelectTrigger aria-label={t.editModeLabel} className="h-8 w-full bg-card">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="restricted">{t.accessModeRestricted}</SelectItem>
                  <SelectItem value="all" disabled={readMode === 'restricted'}>
                    {t.accessModeAll}
                  </SelectItem>
                </SelectContent>
              </Select>
              {readMode === 'restricted' ? (
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {t.restrictedEditHint}
                </p>
              ) : null}
            </div>
          </div>

          {readMode === 'restricted' || editMode === 'restricted' ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[8.5rem_8.5rem_minmax(0,1fr)_auto]">
                <Select
                  value={pickerLevel}
                  onValueChange={(value) => setPickerLevel(value as KbAccessLevel)}
                >
                  <SelectTrigger aria-label={t.accessRulesRead} className="h-8 w-full bg-card">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="read">{t.accessRulesRead}</SelectItem>
                    <SelectItem value="edit">{t.accessRulesEdit}</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={pickerKind}
                  onValueChange={(value) => {
                    setPickerKind(value as KbAccessSubjectKind);
                    setPickerSubjectId('');
                  }}
                >
                  <SelectTrigger aria-label={t.addRuleRole} className="h-8 w-full bg-card">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="role">{t.addRuleRole}</SelectItem>
                    <SelectItem value="department">{t.addRuleDepartment}</SelectItem>
                    <SelectItem value="user">{t.addRuleUser}</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={pickerSubjectId}
                  onValueChange={(value) => setPickerSubjectId(value)}
                >
                  <SelectTrigger
                    aria-label={t.selectSubjectPlaceholder}
                    className="h-8 w-full bg-card"
                  >
                    <SelectValue placeholder={t.selectSubjectPlaceholder} />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {subjectOptions.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Button
                  type="button"
                  size="icon"
                  variant="secondary"
                  aria-label={ui.common.add}
                  title={ui.common.add}
                  disabled={!pickerSubjectId}
                  className="size-8 shrink-0"
                  onClick={handleAdd}
                >
                  <Plus className="size-4" />
                </Button>
              </div>

              {rules.length === 0 ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t.accessRulesEmpty}
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {rules.map((rule) => (
                    <span
                      key={`${rule.subjectKind}:${rule.subjectId}:${rule.level}`}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs"
                    >
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {rule.level === 'edit' ? t.accessRulesEdit : t.accessRulesRead}
                      </span>
                      <span className="font-medium text-foreground">{rule.subjectLabel}</span>
                      <button
                        type="button"
                        aria-label={ui.common.remove}
                        onClick={() => onRemoveRule(rule)}
                        className="text-muted-foreground transition-colors hover:text-danger"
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
