import { Archive, ArchiveRestore, LayoutTemplate } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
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

import { AttributeWindowBuilder } from '../../../../shared/forms/attribute-window-builder.js';
import {
  useArchiveRegistry,
  useRestoreRegistry,
  useUpdateRegistry,
} from '../../../../shared/registries/api/registries-api.js';
import { RegistryAccessEditor } from './registry-access-editor.js';
import { RegistryColumnsEditor } from './registry-columns-editor.js';

type SettingsSection = 'main' | 'columns' | 'form' | 'access';

interface RegistrySettingsDialogProps {
  open: boolean;
  registry: Registry;
  boundDefinitions: readonly CustomFieldDefinition[];
  onClose: () => void;
}

/**
 * Диалог настроек реестра (шестерёнка настройщика, #636):
 * 4 раздела — Основное, Колонки, Форма строки и Права доступа.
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
  const [appendOnly, setAppendOnly] = useState(registry.appendOnly);
  const [titleFieldId, setTitleFieldId] = useState<string>(registry.titleFieldId ?? '__auto__');
  const [access, setAccess] = useState<RegistryAccess>(registry.access);
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateRegistry = useUpdateRegistry();
  const archiveRegistry = useArchiveRegistry();
  const restoreRegistry = useRestoreRegistry();

  useEffect(() => {
    if (!open) return;
    setName(registry.name);
    setDescription(registry.description ?? '');
    setAppendOnly(registry.appendOnly);
    setTitleFieldId(registry.titleFieldId ?? '__auto__');
    setAccess(registry.access);
    setError(null);
  }, [open, registry]);

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(ui.registries.namePlaceholder);
      return;
    }
    setError(null);
    try {
      await updateRegistry.mutateAsync({
        id: registry.id,
        body: {
          name: trimmed,
          description: description.trim() || null,
          appendOnly,
          titleFieldId: titleFieldId === '__auto__' ? null : titleFieldId,
          access,
        },
      });
      onClose();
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
    <>
      <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
        <DialogContent
          className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader className="border-b border-border px-5 py-3.5">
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

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
              {section === 'main' ? (
                <>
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
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
                    <Checkbox
                      checked={appendOnly}
                      onCheckedChange={(checked) => setAppendOnly(Boolean(checked))}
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
                        onClick={() => void restoreRegistry.mutateAsync(registry.id)}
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
                        onClick={() => void archiveRegistry.mutateAsync(registry.id)}
                      >
                        <Archive className="size-3.5" strokeWidth={1.75} />
                        <span className="leading-none pt-px">{ui.registries.archive}</span>
                      </Button>
                    )}
                  </div>
                </>
              ) : null}

              {section === 'columns' ? (
                <RegistryColumnsEditor
                  registryId={registry.id}
                  boundDefinitions={boundDefinitions}
                />
              ) : null}

              {section === 'form' ? (
                <div className="flex flex-col items-start gap-3">
                  <p className="text-xs text-muted-foreground">
                    {ui.forms.builder.titles.registry}: {registry.form.fields.length}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => setFormOpen(true)}
                  >
                    <LayoutTemplate className="size-3.5" strokeWidth={1.75} />
                    <span className="leading-none pt-px">{ui.forms.registries.editRow}</span>
                  </Button>
                </div>
              ) : null}

              {section === 'access' ? (
                <RegistryAccessEditor
                  access={access}
                  appendOnly={appendOnly}
                  onChange={setAccess}
                />
              ) : null}

              {error ? <p className="text-xs text-danger">{error}</p> : null}
            </div>
          </div>

          <DialogFooter className="border-t border-border px-5 py-3">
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

      <AttributeWindowBuilder
        open={formOpen}
        title={`${ui.forms.builder.titles.registry} · ${registry.name}`}
        elements={registry.form.fields}
        definitions={[...boundDefinitions]}
        formulaHostKind="registry_row"
        readOnly={false}
        onDone={(nextFields) => {
          setFormOpen(false);
          void updateRegistry.mutateAsync({
            id: registry.id,
            body: { form: { fields: nextFields } as unknown as AttributeForm },
          });
        }}
        onClose={() => setFormOpen(false)}
      />
    </>
  );
}
