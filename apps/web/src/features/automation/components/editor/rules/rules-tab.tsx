import { useMemo } from 'react';
import type { ProcessCategory, WorkflowRule } from '@nodus/contracts';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Switch } from '@nodus/ui/components/switch';
import { ArrowDown, ArrowUp, CircleAlert, Plus, Trash2, Zap } from 'lucide-react';

import { useAuthStore } from '../../../../../shared/auth-store.js';
import { EntityCardList } from '../../../../../shared/ui/entity-card-list.js';
import { CardTabToolbar } from '../../../../../shared/ui/entity-card/card-tab-toolbar.js';
import type { FilterFieldDef } from '../../../../../shared/views/list-filters.js';
import { ListToolbar, ListToolbarSummary } from '../../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../../shared/views/use-list-toolbar.js';
import { useRuleStates } from '../../../api/rules-api.js';
import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { RuleSettingsDialog } from './rule-settings-dialog.js';

const VIEW_KEY = 'processes.type-rules';

/**
 * Вкладка «Правила» типа процесса (общая для задач и писем, #448):
 * единый стиль списочных вкладок «Процессов» — кнопка «+ Добавить правило»
 * слева, поиск, карточный список (`EntityCardList`) и центральное окно
 * настройки (`RuleSettingsDialog`). Клик по проблеме публикации открывает
 * диалог нужного правила сразу через `selectedRuleId`.
 */
export function RulesTab({
  workflowId,
  category,
  typeId,
  readOnly,
  selectedRuleId,
  onSelectRule,
}: {
  workflowId: string;
  category: ProcessCategory;
  typeId: string;
  readOnly: boolean;
  /** Открытое в центральном окне правило; `null` — список без открытого окна. */
  selectedRuleId: string | null;
  onSelectRule: (ruleId: string | null) => void;
}) {
  const r = ui.automation.rulesUi;
  const toolbar = useListToolbar(VIEW_KEY);
  const document = useRouteDocStore((state) => state.document);
  const rules = useMemo(() => document.rules ?? [], [document.rules]);
  const store = useRouteDocStore.getState;
  const userId = useAuthStore((state) => state.user?.id);
  // Запрос состояний правил требует право настройки маршрута (`workflow.manage` / `project.setup.manage`):
  // в режиме только чтения не шлём фоновый 403 (I8, #1920).
  const statesQuery = useRuleStates(workflowId, !readOnly);
  const disabledIds = useMemo(
    () =>
      new Set(
        (statesQuery.data ?? [])
          .filter((state) => state.disabledAt !== null)
          .map((state) => state.ruleId),
      ),
    [statesQuery.data],
  );
  const openedRule = selectedRuleId
    ? (rules.find((rule) => rule.id === selectedRuleId) ?? null)
    : null;

  const query = toolbar.query.trim();
  // Фильтрация правил маршрута по названию и сводке с fallback по раскладке клавиатуры.
  const visible = useMemo(
    () =>
      filterWithLayoutFallback(
        rules,
        query,
        (rule, needle) =>
          (rule.name.trim() || r.newName).toLowerCase().includes(needle) ||
          ruleSummary(rule).toLowerCase().includes(needle),
      ),
    [rules, query, r.newName],
  );

  function handleAdd() {
    const id = store().addRule();
    if (!id) return;
    if (userId) store().patchRule(id, { ownerId: userId });
    onSelectRule(id);
  }

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<WorkflowRule>[]}
          left={
            readOnly ? undefined : (
              <Button onClick={handleAdd}>
                <Plus data-icon="inline-start" />
                {r.add}
              </Button>
            )
          }
          right={
            <ListToolbarSummary>
              {r.summaryCount.replace('{count}', String(rules.length))}
            </ListToolbarSummary>
          }
        />
      </CardTabToolbar>

      <EntityCardList
        items={visible}
        itemKey={(rule) => rule.id}
        label={r.tab}
        emptyDescription={rules.length === 0 ? r.empty : ui.automation.entry.searchEmpty}
        onOpen={(rule) => onSelectRule(rule.id)}
        icon={(rule) =>
          disabledIds.has(rule.id) ? (
            <span
              aria-label={r.disabledByFailures}
              className="flex size-7 items-center justify-center rounded-lg bg-danger/10 text-danger"
            >
              <CircleAlert className="size-4" strokeWidth={1.75} />
            </span>
          ) : (
            <span className="flex size-7 items-center justify-center rounded-lg bg-accent text-muted-foreground">
              <Zap className="size-4" strokeWidth={1.75} />
            </span>
          )
        }
        title={(rule) => rule.name.trim() || r.newName}
        badges={(rule) => (
          <>
            {disabledIds.has(rule.id) ? (
              <span className="optical-center inline-flex h-5 shrink-0 items-center rounded bg-danger/10 px-1.5 text-xs leading-none text-danger">
                {r.disabledByFailures}
              </span>
            ) : !rule.enabled ? (
              <span className="optical-center inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-xs leading-none text-muted-foreground">
                {r.disabledBadge}
              </span>
            ) : null}
          </>
        )}
        subtitle={(rule) => ruleSummary(rule)}
        trailing={
          readOnly
            ? undefined
            : (rule) => {
                const index = rules.findIndex((entry) => entry.id === rule.id);
                return (
                  <div className="flex items-center gap-1">
                    <Switch
                      checked={rule.enabled}
                      aria-label={`${rule.name.trim() || r.newName}: ${r.enabled}`}
                      onCheckedChange={(enabled) => store().patchRule(rule.id, { enabled })}
                    />
                    {!query ? (
                      <>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={index <= 0}
                          aria-label={ui.nodeKinds.actions.moveUp}
                          onClick={() => store().moveRule(rule.id, index - 1)}
                        >
                          <ArrowUp className="size-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={index >= rules.length - 1}
                          aria-label={ui.nodeKinds.actions.moveDown}
                          onClick={() => store().moveRule(rule.id, index + 1)}
                        >
                          <ArrowDown className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={r.remove}
                      onClick={() => {
                        if (selectedRuleId === rule.id) onSelectRule(null);
                        store().removeRule(rule.id);
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                );
              }
        }
      />

      {openedRule ? (
        <RuleSettingsDialog
          key={openedRule.id}
          rule={openedRule}
          workflowId={workflowId}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          autoDisabled={disabledIds.has(openedRule.id)}
          onClose={() => onSelectRule(null)}
        />
      ) : null}
    </div>
  );
}

/** Краткая однострочная сводка правила для карточки: событие · условия · шаги. */
function ruleSummary(rule: WorkflowRule): string {
  const r = ui.automation.rulesUi;
  const parts: string[] = [r.events[rule.event.kind]];
  if (rule.conditions.length > 0) {
    parts.push(r.summaryConditions.replace('{count}', String(rule.conditions.length)));
  }
  if (rule.steps.length > 0) {
    parts.push(r.summarySteps.replace('{count}', String(rule.steps.length)));
  }
  return parts.join(' · ');
}
