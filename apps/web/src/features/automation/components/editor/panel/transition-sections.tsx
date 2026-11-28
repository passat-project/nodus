import type {
  CustomFieldModule,
  ProcessCategory,
  WorkflowDraftDocument,
  WorkflowDraftTransition,
} from '@nodus/contracts';
import { CUSTOM_FIELD_LIMITS, WORKFLOW_VALIDATORS_BY_CATEGORY, ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import {
  REQUIRABLE_FIELDS,
  VALIDATOR_KINDS,
  defaultRouteIfTarget,
  routeIfOf,
  routeIfWhenOf,
  setAllowReview,
  setMinFiles,
  setRouteIf,
  setRouteIfWhen,
  toggleField,
  toggleValidator,
  validatorOf,
} from '../../../model/transition-rules.js';
import { ModeChoices, PanelField, SwitchRow } from '../../../../../shared/ui/panel/panel-kit.js';
import { ChecksList, ShowConditionsList } from './condition-rule-cards.js';
import { CustomFieldChecks } from './custom-fields-checks.js';
import { AssignNumberRule } from './assign-number-rule.js';
import { CheckRow } from './transition-roles-section.js';
import { usePatchRules } from './use-patch-rules.js';

/**
 * Разделы правил кнопки в окне настроек элемента (#378 ред. 2; окно по
 * центру вместо страниц панели — #1076): «Условия показа», «Проверки»
 * (готовые: подзадачи с галочкой «на утверждении не мешают», чек-лист,
 * время, итог, поля, файлы; свои — общая выборка), «Особые правила»
 * (route_if, «Присвоить номер»).
 */

/** Пропсы разделов правил кнопки и действия в окне настроек (#1076). */
interface SectionProps {
  /** Кнопка-переход или действие: разделу нужны только правила (#633). */
  transition: Pick<WorkflowDraftTransition, 'id' | 'rules'>;
  scope: CustomFieldModule;
  /** Тип процесса: в гейт выбираются только его атрибуты (#432, Р8). */
  typeId?: string;
  readOnly: boolean;
  /** Гейты категории (Р6): у писем задачные факты не считаются — но
   *  проверки общей выборки (#635) доступны обеим категориям. */
  category?: ProcessCategory;
  /** Действие (#633) правится методом стора `patchAction`. */
  kind?: 'transition' | 'action';
}

/** «Условия показа» (#635, окно — #1076): условия по записям и формулы
 *  прячут кнопку, пока не выполнены. */
export function ShowConditionsSection({
  transition,
  typeId,
  readOnly,
  category = 'task',
  kind = 'transition',
}: SectionProps) {
  const patch = usePatchRules(transition, kind);
  return (
    <>
      <p className="text-sm break-words text-muted-foreground">
        {ui.automation.settings.showConditionsLead}
      </p>
      <ShowConditionsList
        rules={transition.rules}
        category={category}
        typeId={typeId}
        readOnly={readOnly}
        patch={patch}
      />
    </>
  );
}

/** «Проверки» (#635, окно — #1076): шесть готовых проверок-заготовок и свои
 *  проверки общей выборки — кнопка видна, но не пускает и называет причину. */
export function ChecksSection({
  transition,
  scope,
  typeId,
  readOnly,
  category = 'task',
  kind = 'transition',
}: SectionProps) {
  const patch = usePatchRules(transition, kind);
  const rules = transition.rules;
  const subtasks = validatorOf(rules, 'no_open_subtasks');
  const fields = validatorOf(rules, 'fields_required');
  const files = validatorOf(rules, 'result_files');
  const kinds = VALIDATOR_KINDS.filter((kind) =>
    (WORKFLOW_VALIDATORS_BY_CATEGORY[category] as readonly string[]).includes(kind),
  );
  /** Заготовки-пресеты (шесть прежних видов) — внутри группы «Проверки». */
  const presets =
    kinds.length > 0 ? (
      <>
        {kinds.map((kind) => (
          <CheckRow
            key={kind}
            checked={validatorOf(rules, kind) !== undefined}
            disabled={readOnly}
            title={ui.automation.validators[kind]}
            hint={ui.automation.panel.validatorHints[kind]}
            onChange={() => patch(toggleValidator(rules, kind))}
          >
            {kind === 'no_open_subtasks' && subtasks ? (
              <CheckRow
                checked={subtasks.allowReview === true}
                disabled={readOnly}
                title={ui.automation.panel.allowReviewSubtasks}
                onChange={(checked) => patch(setAllowReview(rules, checked))}
              />
            ) : null}
            {kind === 'result_files' && files ? (
              <PanelField label={ui.automation.window.minFiles}>
                <Input
                  type="number"
                  min={1}
                  max={5}
                  value={files.min}
                  disabled={readOnly}
                  aria-label={ui.automation.window.minFiles}
                  onChange={(e) => patch(setMinFiles(rules, Number(e.target.value)))}
                />
              </PanelField>
            ) : null}
            {kind === 'fields_required' && fields ? (
              <>
                {REQUIRABLE_FIELDS.map((field) => (
                  <CheckRow
                    key={field}
                    checked={fields.fields.includes(field)}
                    disabled={
                      readOnly || (fields.fields.length === 1 && fields.fields.includes(field))
                    }
                    title={
                      field === 'result' ? ui.tasks.result : ui.automation.requirableFields[field]
                    }
                    onChange={() => patch(toggleField(rules, field))}
                  />
                ))}
                <CustomFieldChecks
                  scope={scope}
                  typeId={typeId}
                  selected={fields.fields}
                  disabled={readOnly}
                  limit={CUSTOM_FIELD_LIMITS.gateFields}
                  limitHint={ui.automation.panel.gateFieldsLimit}
                  onToggle={(key) => patch(toggleField(rules, key))}
                />
              </>
            ) : null}
          </CheckRow>
        ))}
      </>
    ) : null;

  const s = ui.automation.settings;
  return (
    <>
      <p className="text-sm break-words text-muted-foreground">{s.checksLead}</p>
      {presets ? (
        <div className="flex min-w-0 flex-col gap-3">
          <NodeLabel label={s.presets} />
          <div className="grid min-w-0 grid-cols-2 items-start gap-x-6 gap-y-3">{presets}</div>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-col gap-3">
        <NodeLabel label={s.custom} />
        <ChecksList
          rules={rules}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          patch={patch}
        />
      </div>
      <p className="text-xs break-words text-muted-foreground">{ui.automation.conditionsHint}</p>
    </>
  );
}

export function RulesSection({
  transition,
  document: doc,
  readOnly,
  category = 'task',
  typeId,
}: {
  transition: WorkflowDraftTransition;
  document: WorkflowDraftDocument;
  readOnly: boolean;
  /** Пост-действия категории (Р6): у письма — только «Присвоить номер»,
   *  правка каталога закрыта — показываем, что делает кнопка. */
  category?: ProcessCategory;
  /** Тип процесса: counter-поля для «Присвоить номер» (#630, Р4). */
  typeId?: string;
}) {
  const patch = usePatchRules(transition);
  const target = routeIfOf(transition.rules);
  if (category !== 'task') {
    const posts = transition.rules.postFunctions;
    return (
      <>
        {posts.length > 0 ? (
          posts.map((post) => (
            <p key={post.kind} className="text-sm">
              {ui.automation.postFunctions[post.kind as keyof typeof ui.automation.postFunctions]}
            </p>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">{ui.automation.panel.noRules}</p>
        )}
        <p className="text-xs break-words text-muted-foreground">
          {ui.automation.letterCatalogLockedShort}
        </p>
      </>
    );
  }
  return (
    <>
      <SwitchRow
        title={ui.automation.panel.routeIfToggle}
        hint={ui.automation.panel.routeIfHint}
        checked={target !== null}
        disabled={readOnly}
        onChange={(checked) =>
          patch(
            setRouteIf(transition.rules, checked ? defaultRouteIfTarget(doc, transition) : null),
          )
        }
      />
      {target !== null ? (
        <PanelField label={ui.automation.panel.routeIfCondition}>
          <ModeChoices<'approver_is_actor' | 'creator_is_assignee'>
            value={routeIfWhenOf(transition.rules) ?? 'approver_is_actor'}
            disabled={readOnly}
            ariaLabel={ui.automation.panel.routeIfCondition}
            options={[
              {
                value: 'approver_is_actor',
                label: ui.automation.panel.routeIfConditionApprover,
                hint: ui.automation.panel.routeIfConditionHints.approver_is_actor,
              },
              {
                value: 'creator_is_assignee',
                label: ui.automation.panel.routeIfConditionCreator,
                hint: ui.automation.panel.routeIfConditionHints.creator_is_assignee,
              },
            ]}
            onChange={(when) => patch(setRouteIfWhen(transition.rules, when))}
          />
        </PanelField>
      ) : null}
      {target !== null ? (
        <PanelField label={ui.automation.panel.routeIfTarget}>
          <Select
            value={target}
            disabled={readOnly}
            onValueChange={(value) => patch(setRouteIf(transition.rules, value))}
          >
            <SelectTrigger
              className="w-full min-w-0"
              aria-label={ui.automation.panel.routeIfTarget}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {doc.stages
                .filter((s) => s.id !== transition.toStageId)
                .map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </PanelField>
      ) : null}
      <AssignNumberRule transition={transition} typeId={typeId} readOnly={readOnly} patch={patch} />
    </>
  );
}
