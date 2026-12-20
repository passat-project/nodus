import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Plus, SeparatorHorizontal } from 'lucide-react';

import { fieldGroups, type FormBuilderHost } from './builder-host.js';
import { BuilderAlsoLocks } from './builder-locks.js';
import {
  appendItemsToRegion,
  availableOf,
  decorCount,
  fieldCount,
  isBuilderBlock,
  newDecor,
  type BuilderValue,
} from './builder-model.js';
import { PaletteRow } from './builder-palette-row.js';

const b = ui.forms.builder;

/**
 * Палитра полей окна: «Добавить в окно» — поля, которых в окне нет (клик —
 * в конец окна), и «Блоки». Два вида: `chips` — лоток под листом в окне
 * перехода (как было, #496); `rows` — вертикальный список панели полей
 * справа во вкладке «Форма создания» (ревизия 27.11), грамматика списка
 * типов окна атрибута. `header` — собственная шапка секции; в панели её
 * рисует `BuilderRail` (шапка панели в грамматике панели узла).
 */
export function BuilderTray<X>({
  value,
  host,
  onChange,
  layout = 'chips',
  header = true,
}: {
  value: BuilderValue<X>;
  host: FormBuilderHost<X>;
  onChange: (next: BuilderValue<X>) => void;
  layout?: 'chips' | 'rows';
  header?: boolean;
}) {
  const rows = layout === 'rows';
  const allowInterleaved = host.allowInterleavedBlocks === true;
  const full = fieldCount(value.items, host.countsTowardFieldLimit) >= host.limits.fields;
  const optionFull = (key: string) =>
    full && (host.countsTowardFieldLimit ? host.countsTowardFieldLimit(key) : true);
  const available = availableOf(host.catalog, value.items);
  const blocks = (host.blocks ?? []).filter(
    (option) =>
      option.repeatable === true ||
      !value.items.some((item) => isBuilderBlock(item) && item.block === option.block),
  );
  // Системные поля и свои атрибуты — разными группами: настройщик видит, что
  // пришло с сущностью, а что создано в справочнике (#496, 08.11.2026).
  const groups = fieldGroups(available);
  return (
    <section
      className={rows ? 'flex flex-col gap-2' : 'flex flex-col gap-2 rounded-xl bg-muted/40 p-4'}
    >
      {header ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <h3 className="shrink-0 text-sm font-medium whitespace-nowrap">{b.tray}</h3>
          {host.onCreateField ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ml-auto shrink-0"
              onClick={host.onCreateField}
            >
              <Plus className="size-3" strokeWidth={2} />
              {b.createField}
            </Button>
          ) : null}
        </div>
      ) : null}
      {available.length === 0 && blocks.length === 0 ? (
        <p className="text-xs text-muted-foreground">{b.trayEmpty}</p>
      ) : (
        <>
          {groups.map((group) => {
            const showAddAll = group.key === 'structure' && group.options.length >= 2;
            const addAll = () => {
              const items = group.options.map((o) => host.makeField(o.key));
              if (items.length > 0) {
                onChange({
                  ...value,
                  items: appendItemsToRegion(value.items, items, allowInterleaved),
                });
              }
            };
            return (
              <div key={group.key} className="flex flex-col gap-1.5">
                {group.label || showAddAll ? (
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-label-sm text-muted-foreground">
                      {group.label ?? b.groupStructure}
                    </p>
                    {showAddAll ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="px-1.5 text-xs text-muted-foreground hover:text-foreground"
                        onClick={addAll}
                      >
                        <Plus className="size-3" strokeWidth={2} />
                        {b.addGroupAll}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {rows ? (
                  <div className="flex flex-col gap-0.5">
                    {group.options.map((option) => (
                      <PaletteRow
                        key={option.key}
                        preview={host.info(option.key).preview}
                        label={option.label}
                        disabled={optionFull(option.key)}
                        title={optionFull(option.key) ? b.fieldsLimit : undefined}
                        onClick={() =>
                          onChange({
                            ...value,
                            items: appendItemsToRegion(
                              value.items,
                              [host.makeField(option.key)],
                              allowInterleaved,
                            ),
                          })
                        }
                      />
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {group.options.map((option) => (
                      <Button
                        key={option.key}
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={optionFull(option.key)}
                        title={optionFull(option.key) ? b.fieldsLimit : undefined}
                        onClick={() =>
                          onChange({
                            ...value,
                            items: appendItemsToRegion(
                              value.items,
                              [host.makeField(option.key)],
                              allowInterleaved,
                            ),
                          })
                        }
                      >
                        <Plus className="size-3" strokeWidth={2} />
                        {option.label}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {blocks.length > 0 && host.makeBlock ? (
            <div className="flex flex-col gap-1.5">
              {available.length > 0 ? (
                <p className="text-label-sm text-muted-foreground">{b.insertBlocks}</p>
              ) : null}
              {rows ? (
                <div className="flex flex-col gap-0.5">
                  {blocks.map((option) => (
                    <PaletteRow
                      key={option.block}
                      preview={option.preview}
                      label={option.label}
                      onClick={() =>
                        onChange({
                          ...value,
                          items: [...value.items, host.makeBlock!(option.block)],
                        })
                      }
                    />
                  ))}
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {blocks.map((option) => (
                    <Button
                      key={option.block}
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        onChange({
                          ...value,
                          items: [...value.items, host.makeBlock!(option.block)],
                        })
                      }
                    >
                      <Plus className="size-3" strokeWidth={2} />
                      {option.label}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/** Панель полей вкладки «Форма создания» (ревизия 27.11, второй заход —
 *  вердикт владельца: «справа как выдвижная панель, как панель настройки
 *  узла»). Грамматика `EditorPanel`: шапка `h-14` с подписью раздела и
 *  границей, прокручиваемое содержимое; сама панель — в `FormTabLayout`
 *  (фон `bg-card`, бордер слева, ширина 384). Внутри — палитра полей
 *  вертикальным списком и «Закрепить также» там, где у формы есть замки
 *  (тип задачи/письма); в просмотре добавлять нечего — остаются одни замки. */
export function BuilderRail<X>({
  value,
  host,
  readOnly,
  onChange,
}: {
  value: BuilderValue<X>;
  host: FormBuilderHost<X>;
  readOnly: boolean;
  onChange: (next: BuilderValue<X>) => void;
}) {
  return (
    <>
      {readOnly ? null : (
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
          <NodeLabel label={b.tray} />
          {host.onCreateField ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ml-auto shrink-0"
              onClick={host.onCreateField}
            >
              <Plus className="size-3" strokeWidth={2} />
              {b.createField}
            </Button>
          ) : null}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
        {readOnly ? null : (
          <BuilderTray value={value} host={host} onChange={onChange} layout="rows" header={false} />
        )}
        {readOnly ? null : <BuilderRailDecor value={value} host={host} onChange={onChange} />}
        {host.lockMode ? (
          <BuilderAlsoLocks value={value} host={host} readOnly={readOnly} onChange={onChange} />
        ) : null}
      </div>
    </>
  );
}

/** Раздел «Страницы» в правой панели конструктора формы: явная кнопка добавления разрыва страницы. */
function BuilderRailDecor<X>({
  value,
  host,
  onChange,
}: {
  value: BuilderValue<X>;
  host: FormBuilderHost<X>;
  onChange: (next: BuilderValue<X>) => void;
}) {
  if (host.hiddenDecorKinds?.includes('page_break')) return null;
  const decorFull = decorCount(value.items) >= host.limits.decor;
  return (
    <section className="flex flex-col gap-1.5 border-t border-border/70 pt-3">
      <p className="text-label-sm text-muted-foreground">{b.insertDecor}</p>
      <button
        type="button"
        disabled={decorFull}
        title={decorFull ? b.decorLimit : undefined}
        onClick={() =>
          onChange({
            ...value,
            items: appendItemsToRegion(
              value.items,
              [newDecor('page_break')],
              host.allowInterleavedBlocks === true,
            ),
          })
        }
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-secondary-foreground transition-colors hover:bg-accent/40 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
      >
        <SeparatorHorizontal
          className="size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.75}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate">{b.decor.page_break}</span>
        <Plus className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={2} aria-hidden />
      </button>
    </section>
  );
}
