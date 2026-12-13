import { ui, type CustomFieldDefinition } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { useAttributeHost } from '../../../../shared/forms/attribute-form-host.js';
import type { AttributeExtra } from '../../../../shared/forms/attribute-form-model.js';
import { BuilderCanvas } from '../../../../shared/forms/builder/builder-canvas.js';
import type { BuilderValue } from '../../../../shared/forms/builder/builder-model.js';
import { BuilderTray } from '../../../../shared/forms/builder/builder-side.js';

/**
 * Встроенный редактор формы бронирования типа ресурса (#470, §4c):
 * 1-в-1 с эталоном `registry-form-editor.tsx`, но с `allowFormulas: false` и
 * `formulaHostKind: null` (формулы и счётчики для броней ресурсов отключены).
 */
export function ResourceTypeFormPanel({
  typeName,
  definitions,
  value,
  readOnly,
  onChange,
}: {
  typeName: string;
  definitions: readonly CustomFieldDefinition[];
  value: BuilderValue<AttributeExtra>;
  readOnly: boolean;
  onChange: (next: BuilderValue<AttributeExtra>) => void;
}) {
  // Исключаем счётчики — они запрещены для `resource_type` (Р5).
  const allowedDefinitions = definitions.filter((d) => d.type !== 'counter' && !d.isCompany);
  const host = useAttributeHost(
    `${ui.forms.builder.titles.resource} · ${typeName}`,
    allowedDefinitions,
    undefined,
    null,
    undefined,
    readOnly,
    null,
    undefined,
    { allowFormulas: false },
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4">
        <p className="mx-auto mb-3 w-full max-w-xl text-xs text-muted-foreground">
          {ui.calendar.admin.formEmptyHint}
        </p>
        <div className="mx-auto flex min-h-0 w-full max-w-xl flex-1 flex-col overflow-hidden rounded-xl bg-popover ring-1 ring-foreground/10">
          <div className="min-h-0 flex-1 scroll-fade-y overflow-x-hidden overflow-y-auto p-4">
            <BuilderCanvas value={value} host={host} readOnly={readOnly} onChange={onChange} />
          </div>
        </div>
      </div>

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
