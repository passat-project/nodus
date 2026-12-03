import { ui, type CustomFieldDefinition } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { useAttributeHost } from '../../../../shared/forms/attribute-form-host.js';
import type { AttributeExtra } from '../../../../shared/forms/attribute-form-model.js';
import { BuilderCanvas } from '../../../../shared/forms/builder/builder-canvas.js';
import type { BuilderValue } from '../../../../shared/forms/builder/builder-model.js';
import { BuilderTray } from '../../../../shared/forms/builder/builder-side.js';

interface RegistryFormEditorProps {
  /** Название реестра для заголовка хоста конструктора формы. */
  registryName: string;
  /** Привязанные колонки реестра, доступные для добавления в форму строки. */
  definitions: readonly CustomFieldDefinition[];
  /** Текущий черновик элементов формы строки. */
  value: BuilderValue<AttributeExtra>;
  /** Режим только чтения (например, для архивного реестра). */
  readOnly?: boolean;
  /** Колбэк изменения раскладки формы. */
  onChange: (next: BuilderValue<AttributeExtra>) => void;
}

/**
 * Встроенный редактор формы строки реестра (#636) в окне настроек:
 * слева компактный живой лист формы с единственным вертикальным скроллом,
 * справа спокойная панель «Добавить в окно» в том же тоне, что навигация
 * диалога, без лишних разделительных баров.
 */
export function RegistryFormEditor({
  registryName,
  definitions,
  value,
  readOnly = false,
  onChange,
}: RegistryFormEditorProps) {
  const host = useAttributeHost(
    `${ui.forms.builder.titles.registry} · ${registryName}`,
    [...definitions],
    undefined,
    'registry_row',
    undefined,
    readOnly,
    null,
    undefined,
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {/* Левая колонка: компактный живой лист формы строки с одной прокруткой. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4">
        <div className="mx-auto flex min-h-0 w-full max-w-xl flex-1 flex-col overflow-hidden rounded-xl bg-popover ring-1 ring-foreground/10">
          <div className="min-h-0 flex-1 scroll-fade-y overflow-x-hidden overflow-y-auto p-4">
            <BuilderCanvas value={value} host={host} readOnly={readOnly} onChange={onChange} />
          </div>
        </div>
      </div>

      {/* Правая колонка: палитра полей в едином тоне с навигацией окна, без отдельного топ-бара. */}
      {!readOnly ? (
        <aside className="flex w-64 shrink-0 flex-col overflow-hidden border-l border-border bg-muted/20">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto p-4">
            <NodeLabel label={ui.forms.builder.tray} />
            <BuilderTray
              value={value}
              host={host}
              onChange={onChange}
              layout="rows"
              header={false}
            />
          </div>
        </aside>
      ) : null}
    </div>
  );
}
