import type { WorkflowProblem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { ArrowRightLeft, Plus } from 'lucide-react';
import { createPortal } from 'react-dom';

import { ProblemsChip } from './problems-chip.js';
import type { RouteEditorOverlayProblem } from './route-editor-overlay.types.js';

/** Три места единого бара рамы, куда редактор порталит свои группы (#857). */
export interface RouteBarHosts {
  /** Инструменты добавления — сразу за вкладками. */
  tools: HTMLElement | null;
  /** Состояние работы — чип проблем. */
  status: HTMLElement | null;
  /** Главная кнопка — «Опубликовать», крайняя справа. */
  primary: HTMLElement | null;
}

/**
 * Кусочки редактора маршрута для ЕДИНОГО бара рамы (ревизия UI v3, #857):
 * бар — грамматика «слева добавлять, справа завершать», поэтому редактор
 * порталит в раму три группы — инструменты за вкладками, состояние и главную
 * кнопку. Просмотр (письма, нет права) действий не предлагает: остаются
 * только чип проблем. «Сбросить» живёт в плашке черновика на холсте,
 * «Упорядочить» — в наклонном стеку холста; здесь им не место.
 */

/** Ступени ширины бара — литералами (сканер Tailwind не соберёт класс из
 *  конкатенации), контейнер задаёт рама. При 2 инструментах полные подписи
 *  свободно помещаются от 860px; когда добавлены инструменты слоя схемы
 *  (5 кнопок рядом с 6 вкладками), подписи раскрываются только от 1520px,
 *  чтобы главные вкладки рамы оставались полностью видимыми. */
const TOOL_CLASS = 'gap-1 pr-1.5 @min-[860px]:pr-2 @max-[860px]:px-2';
const COMPACT_TOOL_CLASS = 'gap-1 px-2 @min-[1520px]:pr-2.5';
/** Полная подпись — на ширине, где текст свободно помещается рядом с вкладками. */
const FULL_LABEL = 'hidden @min-[860px]:inline';
const COMPACT_FULL_LABEL = 'hidden @min-[1520px]:inline';
/** Единственная иконка инструмента: 14px на всех ступенях (не дублируется в DOM). */
const TOOL_ICON = 'size-3.5 shrink-0';

/**
 * Инструмент бара — тихая кнопка «иконка + подпись», один калибр с главной
 * кнопкой. Поповер «Добавить переход» сам владеет кнопкой (Radix Trigger),
 * поэтому кнопку рисует эта функция, а `onClick` приходит снаружи.
 */
function toolButton({
  label,
  icon,
  compact = false,
  props = {},
}: {
  /** Полное название — доступное имя и `title` на всех ступенях. */
  label: string;
  /** Единственная иконка кнопки — одна и та же на узкой и широкой ступенях. */
  icon: React.ReactNode;
  /** Схлопывать подпись до 1520px, когда в баре много вкладок и инструментов. */
  compact?: boolean;
  props?: { onClick?: () => void };
}) {
  return (
    <Button
      variant="ghost"
      aria-label={label}
      title={label}
      className={compact ? COMPACT_TOOL_CLASS : TOOL_CLASS}
      {...props}
    >
      {icon}
      <span className={compact ? COMPACT_FULL_LABEL : FULL_LABEL}>{label}</span>
    </Button>
  );
}

/** Инструменты добавления — сразу за вкладками; только с правом управления. */
function RouteBarTools({
  compact = false,
  onAddStage,
  addTransition,
}: {
  compact?: boolean;
  onAddStage: () => void;
  /** Кнопка-поповер «Добавить переход»: бар рисует кнопку, редактор оборачивает. */
  addTransition: (trigger: React.ReactNode) => React.ReactNode;
}) {
  return (
    <>
      {toolButton({
        label: ui.automation.addStage,
        icon: <Plus className={TOOL_ICON} />,
        compact,
        props: { onClick: onAddStage },
      })}
      {addTransition(
        toolButton({
          label: ui.automation.addTransitionLabel,
          // Знак отличает инструменты: «+» — новый статус, «⇄» — переход.
          icon: <ArrowRightLeft className={TOOL_ICON} />,
          compact,
        }),
      )}
    </>
  );
}

/** Три группы бара рамы — порталом в хосты, которые рама выделила под редактор
 *  (на вкладке не «Маршрут» и у приостановленной рамы хостов нет). */
export function RouteBarPortals({
  hosts,
  canManage,
  dirty,
  saving = false,
  problems,
  extraTools,
  extraProblems = [],
  onAddStage,
  addTransition,
  onProblemClick,
  onPublish,
}: {
  hosts: RouteBarHosts | null | undefined;
  canManage: boolean;
  dirty: boolean;
  saving?: boolean;
  problems: readonly WorkflowProblem[];
  /** Дополнительные инструменты единого холста схемы проекта (ADR-0065 п. 4). */
  extraTools?: React.ReactNode;
  /** Проблемы подключённого слоя схемы проекта. */
  extraProblems?: readonly RouteEditorOverlayProblem[];
  onAddStage: () => void;
  addTransition: (trigger: React.ReactNode) => React.ReactNode;
  onProblemClick: (problem: WorkflowProblem) => void;
  onPublish: () => void;
}) {
  if (!hosts) return null;
  const totalProblems = problems.length + extraProblems.length;
  const errors =
    problems.filter((p) => p.severity === 'error').length +
    extraProblems.filter((p) => p.severity === 'error').length;
  return (
    <>
      {hosts.tools && canManage
        ? createPortal(
            <>
              <RouteBarTools
                compact={Boolean(extraTools)}
                onAddStage={onAddStage}
                addTransition={addTransition}
              />
              {extraTools}
            </>,
            hosts.tools,
          )
        : null}
      {/* Чип проблем — и в просмотре: заблокированная публикация без
          объяснения хуже; только когда проблемы есть. */}
      {hosts.status && totalProblems > 0
        ? createPortal(
            <ProblemsChip
              problems={problems}
              extraProblems={extraProblems}
              onProblemClick={onProblemClick}
            />,
            hosts.status,
          )
        : null}
      {hosts.primary && canManage
        ? createPortal(
            <Button
              size="default"
              disabled={!dirty || errors > 0 || saving}
              title={errors > 0 ? `${ui.automation.problemsFixFirst} ${errors}` : undefined}
              onClick={onPublish}
            >
              {ui.automation.publish}
            </Button>,
            hosts.primary,
          )
        : null}
    </>
  );
}
