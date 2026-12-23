import { FolderPlus, Plus, Trash2 } from 'lucide-react';
import {
  countFilterRules,
  FILTER_LIMITS,
  filtersStrings,
  type FilterGroup,
  type FilterLogic,
  type FilterRule,
  type FilterSubGroup,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { AdvancedFilterRuleRow } from './advanced-filter-rule-row.js';
import type { FilterFieldDef } from './list-filters.js';

/**
 * Конструктор дерева условий `И / ИЛИ` (до 2 уровней вложенности, ≤ 20 правил)
 * внутри окна «Расширенный фильтр» (#1319).
 */
export function AdvancedFilterRulesBuilder<T>({
  tree,
  defs,
  excludeFieldIds,
  fieldKeyMap,
  reverseKeyMap,
  disabled = false,
  compact = false,
  emptyHint,
  hideHeader = false,
  makeBlankRule,
  onChange,
}: {
  tree: FilterGroup;
  defs: readonly FilterFieldDef<T>[];
  excludeFieldIds?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  /** Режим только чтения (#1749). */
  disabled?: boolean;
  /** Компактная ширина контролов (для встраивания в диалог атрибута, #1749). */
  compact?: boolean;
  /** Свой текст при пустом списке правил. */
  emptyHint?: string;
  /** Скрыть верхнюю полосу «Условия · И/ИЛИ» (когда родитель рисует свой заголовок). */
  hideHeader?: boolean;
  makeBlankRule: () => FilterRule;
  onChange: (updater: (prev: FilterGroup) => FilterGroup) => void;
}) {
  const s = filtersStrings.advanced;
  const totalRules = countFilterRules(tree);
  const atLimit = totalRules >= FILTER_LIMITS.maxRules;

  const addRootRule = () => {
    if (disabled || atLimit) return;
    onChange((prev) => ({ ...prev, items: [...prev.items, makeBlankRule()] }));
  };

  const addSubGroup = () => {
    if (disabled || atLimit) return;
    const sub: FilterSubGroup = {
      kind: 'group',
      logic: tree.logic === 'and' ? 'or' : 'and',
      items: [makeBlankRule()],
    };
    onChange((prev) => ({ ...prev, items: [...prev.items, sub] }));
  };

  return (
    <div className="flex flex-col gap-2.5">
      {!hideHeader ? (
        <div className="flex items-center justify-between gap-2">
          <NodeLabel label={s.conditionsSection} />
          <LogicToggle
            value={tree.logic}
            disabled={disabled}
            onChange={(logic) => onChange((prev) => ({ ...prev, logic }))}
          />
        </div>
      ) : tree.items.length > 1 ? (
        <div className="flex items-center justify-end">
          <LogicToggle
            value={tree.logic}
            disabled={disabled}
            onChange={(logic) => onChange((prev) => ({ ...prev, logic }))}
          />
        </div>
      ) : null}

      {tree.items.length === 0 ? (
        <p className="rounded-md bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
          {emptyHint ?? s.emptyRulesHint}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {tree.items.map((item, idx) =>
            item.kind === 'rule' ? (
              <AdvancedFilterRuleRow
                key={idx}
                rule={item}
                defs={defs}
                excludeFieldIds={excludeFieldIds}
                fieldKeyMap={fieldKeyMap}
                reverseKeyMap={reverseKeyMap}
                disabled={disabled}
                compact={compact}
                onChange={(next) =>
                  onChange((prev) => ({
                    ...prev,
                    items: prev.items.map((it, i) => (i === idx ? next : it)),
                  }))
                }
                onRemove={() =>
                  onChange((prev) => ({
                    ...prev,
                    items: prev.items.filter((_, i) => i !== idx),
                  }))
                }
              />
            ) : (
              <div
                key={idx}
                className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <LogicToggle
                    value={item.logic}
                    disabled={disabled}
                    onChange={(logic) =>
                      onChange((prev) => ({
                        ...prev,
                        items: prev.items.map((it, i) =>
                          i === idx && it.kind === 'group' ? { ...it, logic } : it,
                        ),
                      }))
                    }
                  />
                  {!disabled ? (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={atLimit}
                        className="h-7 gap-1 px-2 text-xs"
                        onClick={() =>
                          onChange((prev) => ({
                            ...prev,
                            items: prev.items.map((it, i) =>
                              i === idx && it.kind === 'group'
                                ? { ...it, items: [...it.items, makeBlankRule()] }
                                : it,
                            ),
                          }))
                        }
                      >
                        <Plus className="size-3" />
                        {s.addRule}
                      </Button>
                      <button
                        type="button"
                        aria-label={s.removeGroup}
                        onClick={() =>
                          onChange((prev) => ({
                            ...prev,
                            items: prev.items.filter((_, i) => i !== idx),
                          }))
                        }
                        className="rounded p-1 text-muted-foreground hover:text-danger"
                      >
                        <Trash2 className="size-[0.8rem]" />
                      </button>
                    </div>
                  ) : null}
                </div>
                {item.items.map((subRule, subIdx) => (
                  <AdvancedFilterRuleRow
                    key={subIdx}
                    rule={subRule}
                    defs={defs}
                    excludeFieldIds={excludeFieldIds}
                    fieldKeyMap={fieldKeyMap}
                    reverseKeyMap={reverseKeyMap}
                    disabled={disabled}
                    compact={compact}
                    onChange={(nextRule) =>
                      onChange((prev) => ({
                        ...prev,
                        items: prev.items.map((it, i) =>
                          i === idx && it.kind === 'group'
                            ? {
                                ...it,
                                items: it.items.map((sr, si) => (si === subIdx ? nextRule : sr)),
                              }
                            : it,
                        ),
                      }))
                    }
                    onRemove={() =>
                      onChange((prev) => ({
                        ...prev,
                        items: prev.items.map((it, i) =>
                          i === idx && it.kind === 'group'
                            ? { ...it, items: it.items.filter((_, si) => si !== subIdx) }
                            : it,
                        ),
                      }))
                    }
                  />
                ))}
              </div>
            ),
          )}
        </div>
      )}

      {!disabled ? (
        <div className="flex items-center gap-2 pt-0.5">
          <Button
            type="button"
            variant="ghost"
            disabled={atLimit}
            className="h-8 gap-1.5 px-2.5 text-xs"
            onClick={addRootRule}
          >
            <Plus className="size-[0.8rem]" />
            {s.addRule}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={atLimit}
            className="h-8 gap-1.5 px-2.5 text-xs"
            onClick={addSubGroup}
          >
            <FolderPlus className="size-[0.8rem]" />
            {s.addGroup}
          </Button>
          {atLimit ? <span className="text-xs text-muted-foreground">{s.limitReached}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Переключатель логической связки группы `И / ИЛИ`. */
function LogicToggle({
  value,
  disabled = false,
  onChange,
}: {
  value: FilterLogic;
  disabled?: boolean;
  onChange: (next: FilterLogic) => void;
}) {
  const s = filtersStrings.advanced;
  return (
    <div className="inline-flex rounded-md bg-muted p-0.5 text-xs">
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange('and')}
        className={cn(
          'rounded px-2 py-0.5 font-medium transition-colors disabled:opacity-60',
          value === 'and'
            ? 'bg-card text-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {s.logicAndShort}
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange('or')}
        className={cn(
          'rounded px-2 py-0.5 font-medium transition-colors disabled:opacity-60',
          value === 'or'
            ? 'bg-card text-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {s.logicOrShort}
      </button>
    </div>
  );
}
