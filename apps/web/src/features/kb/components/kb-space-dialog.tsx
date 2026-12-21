import { useEffect, useRef, useState } from 'react';
import { Archive, RotateCcw } from 'lucide-react';
import {
  KB_LIMITS,
  ui,
  type KbAccessMode,
  type KbProjectEditMode,
  type KbSpaceDetail,
  type KbSpaceIcon,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { Textarea } from '@nodus/ui/components/textarea';

import { useDepartmentsList } from '../../../shared/api/departments-list.js';
import { useRoles } from '../../../shared/api/roles.js';
import { useActiveUsersList } from '../../../shared/api/users-list.js';
import {
  useCreateKbSpace,
  useToggleArchiveKbSpace,
  useUpdateKbSpace,
  useUpdateKbSpaceAccess,
} from '../api/kb-queries.js';
import { KbSpaceAccessSection, type DraftKbAccessRule } from './kb-space-access-section.js';
import { KbSpaceAppearanceSection } from './kb-space-appearance-section.js';

const t = ui.kb;

export interface KbSpaceDialogProps {
  open: boolean;
  space: KbSpaceDetail | null;
  onOpenChange: (open: boolean) => void;
  onSaved?: (spaceId: string) => void;
}

/**
 * Диалог создания и настройки базы знаний (реквизиты, иконка, цвет, куратор, права доступа) (#1208).
 * Не закрывается по клику мимо окна (форма ввода, канон `nodus-ui-style`).
 */
export function KbSpaceDialog({ open, space, onOpenChange, onSaved }: KbSpaceDialogProps) {
  const isEdit = Boolean(space);
  const isProject = space?.kind === 'project';

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState<KbSpaceIcon>('book-open');
  const [tone, setTone] = useState<number>(1);
  const [curatorId, setCuratorId] = useState<string>('');
  const [readMode, setReadMode] = useState<KbAccessMode>('all');
  const [editMode, setEditMode] = useState<KbAccessMode>('restricted');
  const [projectEditMode, setProjectEditMode] = useState<KbProjectEditMode>('participants');
  const [rules, setRules] = useState<DraftKbAccessRule[]>([]);

  const { data: roles = [] } = useRoles();
  const departments = useDepartmentsList();
  const { data: usersPage } = useActiveUsersList({ enabled: open });
  const users = usersPage?.items ?? [];

  const createSpace = useCreateKbSpace();
  const updateSpace = useUpdateKbSpace(space?.id ?? '');
  const updateAccess = useUpdateKbSpaceAccess(space?.id ?? '');
  const toggleArchive = useToggleArchiveKbSpace(space?.id ?? '');
  /** Ключ последней инициализации формы: защищает введённые поля от сброса фоновым WS-рефетчем (#1709). */
  const initializedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      return;
    }
    const initKey = space ? `edit:${space.id}` : 'create';
    if (initializedKeyRef.current === initKey) return;
    initializedKeyRef.current = initKey;
    if (space) {
      setName(space.name);
      setDescription(space.description);
      setIcon(space.icon);
      setTone(space.tone);
      setCuratorId(space.curator?.id ?? '');
      setReadMode(space.readMode);
      setEditMode(
        space.readMode === 'restricted' && space.editMode === 'all' ? 'restricted' : space.editMode,
      );
      setProjectEditMode(space.projectEditMode);
      setRules(
        space.accessRules.map((r) => ({
          subjectKind: r.subjectKind,
          subjectId: r.subjectId,
          subjectLabel: r.subjectLabel,
          level: r.level,
        })),
      );
    } else {
      setName('');
      setDescription('');
      setIcon('book-open');
      setTone(1);
      setCuratorId('');
      setReadMode('all');
      setEditMode('restricted');
      setProjectEditMode('participants');
      setRules([]);
    }
  }, [open, space]);

  const handleAddRule = (nextRule: DraftKbAccessRule) => {
    setRules((prev) =>
      prev.some(
        (r) =>
          r.subjectKind === nextRule.subjectKind &&
          r.subjectId === nextRule.subjectId &&
          r.level === nextRule.level,
      )
        ? prev
        : [...prev, nextRule],
    );
  };

  const handleRemoveRule = (rule: DraftKbAccessRule) => {
    setRules((prev) =>
      prev.filter(
        (item) =>
          !(
            item.subjectKind === rule.subjectKind &&
            item.subjectId === rule.subjectId &&
            item.level === rule.level
          ),
      ),
    );
  };

  const saving = createSpace.isPending || updateSpace.isPending || updateAccess.isPending;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;

    if (!space) {
      const created = await createSpace.mutateAsync({
        kind: 'corporate',
        name: trimmed,
        description: description.trim(),
        icon,
        tone,
        readMode,
        editMode,
        projectEditMode: 'participants',
        curatorId: curatorId || null,
        accessRules: rules.map(({ subjectKind, subjectId, level }) => ({
          subjectKind,
          subjectId,
          level,
        })),
      });
      onOpenChange(false);
      onSaved?.(created.id);
      return;
    }

    await updateSpace.mutateAsync({
      name: trimmed,
      description: description.trim(),
      icon,
      tone,
      curatorId: curatorId || null,
      ...(isProject ? { projectEditMode } : {}),
    });

    if (!isProject) {
      await updateAccess.mutateAsync({
        readMode,
        editMode,
        rules: rules.map(({ subjectKind, subjectId, level }) => ({
          subjectKind,
          subjectId,
          level,
        })),
      });
    }

    onOpenChange(false);
    onSaved?.(space.id);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onInteractOutside={(event) => event.preventDefault()}
        className="max-h-[88vh] overflow-y-auto p-5 sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>{isEdit ? t.spaceDialogEditTitle : t.spaceDialogCreateTitle}</DialogTitle>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col gap-4">
          <div data-mobile-form-body="" className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t.fieldName}</label>
              <Input
                value={name}
                maxLength={KB_LIMITS.spaceNameMax}
                onChange={(event) => setName(event.target.value)}
                placeholder={t.fieldNamePlaceholder}
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t.fieldDescription}
              </label>
              <Textarea
                value={description}
                maxLength={KB_LIMITS.spaceDescriptionMax}
                rows={2}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={t.fieldDescriptionPlaceholder}
              />
            </div>

            <KbSpaceAppearanceSection
              icon={icon}
              tone={tone}
              curatorId={curatorId}
              users={users}
              onIconChange={setIcon}
              onToneChange={setTone}
              onCuratorChange={setCuratorId}
            />

            <KbSpaceAccessSection
              isProject={isProject}
              readMode={readMode}
              editMode={editMode}
              projectEditMode={projectEditMode}
              rules={rules}
              roles={roles}
              departments={departments}
              users={users}
              onReadModeChange={(nextReadMode) => {
                setReadMode(nextReadMode);
                if (nextReadMode === 'restricted' && editMode === 'all') {
                  setEditMode('restricted');
                }
              }}
              onEditModeChange={(nextEditMode) => {
                if (readMode === 'restricted' && nextEditMode === 'all') return;
                setEditMode(nextEditMode);
              }}
              onProjectEditModeChange={setProjectEditMode}
              onAddRule={handleAddRule}
              onRemoveRule={handleRemoveRule}
            />
          </div>

          <DialogFooter className="flex flex-col-reverse items-stretch gap-2 pt-1 sm:flex-row sm:items-center sm:justify-between">
            {space ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={toggleArchive.isPending}
                onClick={() => {
                  void toggleArchive.mutateAsync(!space.archivedAt).then(() => onOpenChange(false));
                }}
              >
                {space.archivedAt ? (
                  <>
                    <RotateCcw className="mr-1.5 size-3.5" />
                    {t.restoreSpace}
                  </>
                ) : (
                  <>
                    <Archive className="mr-1.5 size-3.5" />
                    {t.archiveSpace}
                  </>
                )}
              </Button>
            ) : (
              <span className="hidden sm:inline" />
            )}

            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="sm:ml-auto"
              onClick={() => onOpenChange(false)}
            >
              {ui.common.cancel}
            </Button>
            <Button type="submit" size="sm" disabled={saving || !name.trim()}>
              {ui.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
