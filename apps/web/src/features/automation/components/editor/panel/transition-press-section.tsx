import { useState } from 'react';
import type {
  PressConfigDraft,
  PressOrder,
  PressQuorum,
  ProcessCategory,
  WorkflowDraftTransition,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';

import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { CommitInput } from '../../../../../shared/ui/panel/commit-field.js';
import { PanelField, Segmented, SwitchRow } from '../../../../../shared/ui/panel/panel-kit.js';
import { PressSourcesEditor } from './press-source-editor.js';

/** Сводка раздела «Кнопку жмут несколько» в панели кнопки. */
export function pressSummary(transition: WorkflowDraftTransition): string {
  const press = transition.press;
  if (!press) return ui.automation.press.summaryOff;
  if (press.sources.length === 0) return ui.automation.press.summaryEmpty;
  const source =
    press.sources.length === 1
      ? ui.automation.press.sources[press.sources[0]!.kind]
      : `${ui.automation.press.sourcesLabel}: ${press.sources.length}`;
  return `${source} · ${ui.automation.press.quorum[press.quorum.kind]} · ${ui.automation.press.order[press.order]}`;
}

function defaultPress(): PressConfigDraft {
  return {
    sources: [{ kind: 'coexecutors' }],
    quorum: { kind: 'all' },
    order: 'parallel',
    excludeAuthor: true,
  };
}

/** Поле ввода числа участников кворума: держит промежуточный строковый ввод
 *  локально, в стор записывает только валидные целые в диапазоне 1..100,
 *  а на потере фокуса синхронизируется обратно с сохранённым значением. */
function QuorumCountInput({
  count,
  disabled,
  onCommit,
}: {
  count: number;
  disabled: boolean;
  onCommit: (next: number) => void;
}) {
  const [raw, setRaw] = useState(() => String(count));
  const [prevCount, setPrevCount] = useState(count);
  if (count !== prevCount) {
    setPrevCount(count);
    setRaw(String(count));
  }

  return (
    <Input
      type="number"
      min={1}
      max={100}
      value={raw}
      disabled={disabled}
      aria-label={ui.automation.press.quorumCountLabel}
      onChange={(event) => {
        const next = event.target.value;
        setRaw(next);
        if (/^\d+$/.test(next)) {
          const parsed = Number(next);
          if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 100) {
            onCommit(parsed);
          }
        }
      }}
      onBlur={() => setRaw(String(count))}
    />
  );
}

/** Раздел кнопки «Кнопку жмут несколько» (#434, ADR-0025 п.5). */
export function TransitionPressSection({
  transition,
  readOnly,
  category,
}: {
  transition: WorkflowDraftTransition;
  readOnly: boolean;
  category: ProcessCategory;
}) {
  const patch = useRouteDocStore.getState().patchTransition;
  const press = transition.press;
  const set = (next: PressConfigDraft | null) => patch(transition.id, { press: next });

  if (!press) {
    return (
      <SwitchRow
        title={ui.automation.press.sectionTitle}
        checked={false}
        disabled={readOnly}
        onChange={() => set(defaultPress())}
      />
    );
  }

  const setLabel = (key: 'waiting' | 'pressed' | 'withdraw', value: string) => {
    const labels = { ...(press.labels ?? {}) };
    const trimmed = value.trim();
    if (trimmed) labels[key] = trimmed;
    else delete labels[key];
    set({ ...press, labels: Object.keys(labels).length > 0 ? labels : undefined });
  };

  const setQuorum = (kind: PressQuorum['kind']) => {
    const quorum: PressQuorum =
      kind === 'count'
        ? {
            kind: 'count',
            count: Math.max(1, press.quorum.kind === 'count' ? press.quorum.count : 2),
          }
        : { kind };
    set({ ...press, quorum });
  };

  return (
    <>
      <SwitchRow
        title={ui.automation.press.sectionTitle}
        checked
        disabled={readOnly}
        onChange={() => set(null)}
      />

      <PressSourcesEditor
        sources={press.sources}
        onChange={(sources) => set({ ...press, sources })}
        readOnly={readOnly}
        category={category}
      />

      <PanelField label={ui.automation.press.quorumLabel}>
        <Segmented
          value={press.quorum.kind}
          disabled={readOnly}
          options={[
            { value: 'all', label: ui.automation.press.quorum.all },
            { value: 'any', label: ui.automation.press.quorum.any },
            { value: 'count', label: ui.automation.press.quorum.count },
          ]}
          onChange={(kind) => setQuorum(kind as PressQuorum['kind'])}
        />
        {press.quorum.kind === 'count' ? (
          <QuorumCountInput
            key={transition.id}
            count={press.quorum.count}
            disabled={readOnly}
            onCommit={(count) => set({ ...press, quorum: { kind: 'count', count } })}
          />
        ) : null}
      </PanelField>

      <PanelField label={ui.automation.press.orderLabel}>
        <Segmented
          value={press.order}
          disabled={readOnly}
          options={[
            { value: 'parallel', label: ui.automation.press.order.parallel },
            { value: 'sequential', label: ui.automation.press.order.sequential },
          ]}
          onChange={(order) => set({ ...press, order: order as PressOrder })}
        />
      </PanelField>

      <PanelField label={ui.automation.press.waitingLabel}>
        <CommitInput
          value={press.labels?.waiting ?? ''}
          disabled={readOnly}
          maxLength={24}
          placeholder={ui.tasks.press.waiting}
          aria-label={ui.automation.press.waitingLabel}
          onCommit={(value) => setLabel('waiting', value)}
        />
      </PanelField>

      <PanelField label={ui.automation.press.pressedLabel}>
        <CommitInput
          value={press.labels?.pressed ?? ''}
          disabled={readOnly}
          maxLength={24}
          placeholder={ui.tasks.press.submitted}
          aria-label={ui.automation.press.pressedLabel}
          onCommit={(value) => setLabel('pressed', value)}
        />
      </PanelField>

      <PanelField label={ui.automation.press.withdrawLabel}>
        <CommitInput
          value={press.labels?.withdraw ?? ''}
          disabled={readOnly}
          maxLength={24}
          placeholder={ui.tasks.press.withdraw}
          aria-label={ui.automation.press.withdrawLabel}
          onCommit={(value) => setLabel('withdraw', value)}
        />
      </PanelField>
      <p className="text-xs text-muted-foreground">{ui.automation.press.statusLabelsHint}</p>

      <p className="text-xs text-muted-foreground">{ui.automation.press.windowHint}</p>

      <SwitchRow
        title={ui.automation.press.excludeAuthorLabel}
        checked={press.excludeAuthor}
        disabled={readOnly}
        onChange={(excludeAuthor) => set({ ...press, excludeAuthor })}
      />
    </>
  );
}
