import { Archive, ArchiveRestore } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  checkFormDecor,
  errorMessages,
  ui,
  type AttributeForm,
  type CustomFieldDefinition,
  type Registry,
  type RegistryAccess,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Textarea } from '@nodus/ui/components/textarea';
import { cn } from '@nodus/ui/lib/utils';

import {
  attributeFieldKey,
  attributeFromBuilder,
  attributeToBuilder,
  type AttributeExtra,
} from '../../../../shared/forms/attribute-form-model.js';
import type { BuilderValue } from '../../../../shared/forms/builder/builder-model.js';
import {
  useArchiveRegistry,
  useRestoreRegistry,
  useUpdateRegistry,
} from '../../../../shared/registries/api/registries-api.js';
import { RegistryAccessEditor } from './registry-access-editor.js';
import { RegistryColumnsEditor } from './registry-columns-editor.js';
import { RegistryFormEditor } from './registry-form-editor.js';

type SettingsSection = 'main' | 'columns' | 'form' | 'access';

interface RegistrySettingsDialogProps {
  open: boolean;
  registry: Registry;
  boundDefinitions: readonly CustomFieldDefinition[];
  onClose: () => void;
}

/**
 * Диалог настроек реестра (шестерёнка настройщика, #636):
 * 4 раздела — Основное, Колонки, Форма строки и Права доступа;
 * фиксированные размеры окна (`sm:max-w-5xl`, `h-[min(44rem,88vh)]`), чтобы
 * встроенный конструктор формы с палитрой полей открывался сразу без лишнего
 * модального окна и двойных скроллбаров.
 */
export function RegistrySettingsDialog({
  open,
  registry,
  boundDefinitions,
  onClose,
}: RegistrySettingsDialogProps) {
  const [section, setSection] = useState<SettingsSection>('main');
  const [name, setName] = useState(registry.name);
  const [description, setDescription] = useState(registry.description ?? '');
  const [titleFieldId, setTitleFieldId] = useState<string>(registry.titleFieldId ?? '__auto__');
  const [appendOnly, setAppendOnly] = useState<boolean>(Boolean(registry.appendOnly));
  const [access, setAccess] = useState<RegistryAccess>(registry.access);
  const [formValue, setFormValue] = useState<BuilderValue<AttributeExtra>>(() =>
    attributeToBuilder(registry.form.fields),
  );
  const [error, setError] = useState<string | null>(null);

  const updateRegistry = useUpdateRegistry();
  const archiveRegistry = useArchiveRegistry();
  const restoreRegistry = useRestoreRegistry();
  const registryRef = useRef(registry);
  registryRef.current = registry;

  // Инициализируем черновик только при открытии диалога или смене реестра —
  // фоновый refetch (например, после отвязки колонки) не должен сбрасывать правки (#636).
  useEffect(() => {
    if (!open) return;
    const current = registryRef.current;
    setName(current.name);
    setDescription(current.description ?? '');
    setTitleFieldId(current.titleFieldId ?? '__auto__');
    setAppendOnly(Boolean(current.appendOnly));
    setAccess(current.access);
    setFormValue(attributeToBuilder(current.form.fields));
    setError(null);
  }, [open, registry.id]);

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setSection('main');
      setError(ui.registries.namePlaceholder);
      return;
    }
    if (checkFormDecor(formValue.items).length > 0) {
      setSection('form');
      setError(ui.forms.builder.decorEmpty);
      return;
    }
    setError(null);
    try {
      await updateRegistry.mutateAsync({
        id: registry.id,
        body: {
          name: trimmed,
          description: description.trim() || null,
          titleFieldId: titleFieldId === '__auto__' ? null : titleFieldId,
          appendOnly,
          access,
          form: { fields: attributeFromBuilder(formValue) } as unknown as AttributeForm,
        },
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : errorMessages.INTERNAL_ERROR);
    }
  };

  const handleArchiveToggle = async (restore: boolean) => {
    setError(null);
    try {
      if (restore) await restoreRegistry.mutateAsync(registry.id);
      else await archiveRegistry.mutateAsync(registry.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : errorMessages.INTERNAL_ERROR);
    }
  };

  const navItems: { id: SettingsSection; label: string }[] = [
    { id: 'main', label: ui.registries.sections.main },
    { id: 'columns', label: ui.registries.sections.columns },
    { id: 'form', label: ui.registries.sections.form },
    { id: 'access', label: ui.registries.sections.access },
  ];

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent
        className="flex h-[min(44rem,88vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="shrink-0 border-b border-border px-5 py-3.5">
          <DialogTitle>
            {ui.registries.settings} — {registry.name}
          </DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <nav className="flex w-44 shrink-0 flex-col gap-1 border-r border-border bg-muted/20 p-2">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={cn(
                  'flex items-center rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors',
                  section === item.id
                    ? 'bg-accent text-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
              >
                <span className="leading-none pt-px">{item.label}</span>
              </button>
            ))}
          </nav>

          {section === 'form' ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <RegistryFormEditor
                registryName={name.trim() || registry.name}
                definitions={boundDefinitions}
                value={formValue}
                onChange={setFormValue}
              />
            </div>
          ) : (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto p-5">
              {section === 'main' ? (
                <div className="flex max-w-2xl flex-col gap-4">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="reg-set-name" className="text-xs font-medium text-foreground">
                      {ui.registries.nameLabel}
                    </label>
                    <Input
                      id="reg-set-name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="reg-set-desc" className="text-xs font-medium text-foreground">
                      {ui.registries.descriptionLabel}
                    </label>
                    <Textarea
                      id="reg-set-desc"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      rows={2}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      {ui.registries.titleFieldLabel}
                    </span>
                    <Select value={titleFieldId} onValueChange={setTitleFieldId}>
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectItem value="__auto__">{ui.registries.titleFieldAuto}</SelectItem>
                        {boundDefinitions.map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border/70 px-3 py-2.5">
                    <Checkbox
                      checked={appendOnly}
                      onCheckedChange={(v) => setAppendOnly(Boolean(v))}
                      className="mt-0.5"
                    />
                    <span className="flex flex-col gap-0.5">
                      <span className="text-xs font-medium text-foreground">
                        {ui.registries.appendOnlyLabel}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {ui.registries.appendOnlyHint}
                      </span>
                    </span>
                  </label>
                  <div className="border-t border-border/60 pt-3">
                    {registry.archivedAt ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        disabled={restoreRegistry.isPending}
                        onClick={() => void handleArchiveToggle(true)}
                      >
                        <ArchiveRestore className="size-3.5" strokeWidth={1.75} />
                        <span className="leading-none pt-px">{ui.registries.restore}</span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1.5 text-danger hover:text-danger"
                        disabled={archiveRegistry.isPending}
                        onClick={() => void handleArchiveToggle(false)}
                      >
                        <Archive className="size-3.5" strokeWidth={1.75} />
                        <span className="leading-none pt-px">{ui.registries.archive}</span>
                      </Button>
                    )}
                  </div>
                </div>
              ) : null}

              {section === 'columns' ? (
                <RegistryColumnsEditor
                  registryId={registry.id}
                  boundDefinitions={boundDefinitions}
                  onUnbound={(fieldId) => {
                    // Убираем отвязанное поле (`field:<id>`) из локального черновика формы, замков и заголовка.
                    const fieldKey = attributeFieldKey(fieldId);
                    setFormValue((prev) => ({
                      ...prev,
                      items: prev.items.filter(
                        (item) =>
                          item.kind !== 'field' || (item.key !== fieldKey && item.key !== fieldId),
                      ),
                      locks: prev.locks.filter(
                        (lock) => lock.key !== fieldKey && lock.key !== fieldId,
                      ),
                    }));
                    setTitleFieldId((prev) => (prev === fieldId ? '__auto__' : prev));
                  }}
                />
              ) : null}

              {section === 'access' ? (
                <RegistryAccessEditor access={access} onChange={setAccess} />
              ) : null}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 items-center border-t border-border px-5 py-3">
          {error ? <p className="mr-auto text-xs text-danger">{error}</p> : null}
          <Button type="button" variant="outline" onClick={onClose}>
            <span className="leading-none pt-px">{ui.common.cancel}</span>
          </Button>
          <Button
            type="button"
            disabled={updateRegistry.isPending}
            onClick={() => void handleSave()}
          >
            <span className="leading-none pt-px">{ui.common.save}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
