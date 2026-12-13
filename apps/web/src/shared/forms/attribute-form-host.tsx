import { useMemo, type ReactNode } from 'react';
import type {
  CustomFieldDefinition,
  FieldFormState,
  FormulaHostKind,
  FormulaNode,
  ProjectFolderTree,
} from '@nodus/contracts';
import { FORM_LAYOUT_LIMITS, ui } from '@nodus/contracts';

import { TypeFormulaControl } from '../custom-fields/formula/type-formula-control.js';
import { PanelField } from '../ui/panel/panel-kit.js';
import { SegmentedControl } from '../ui/segmented-control.js';
import {
  attributeFieldKey,
  attributeFolderNodeKey,
  fieldIdOfAttributeKey,
  systemKeyOfAttributeKey,
  treeNodeIdOfAttributeKey,
  type AttributeExtra,
} from './attribute-form-model.js';
import {
  FolderNodeFieldSettings,
  folderNodePaletteLabel,
  orderedInteractiveFolderNodes,
  previewKindOfFolderNode,
  ProjectStructureBlockPreview,
} from './attribute-structure-settings.js';
import type {
  BuilderFieldInfo,
  BuilderOption,
  FormBuilderHost,
  PreviewKind,
} from './builder/builder-host.js';
import { newDecorId, type BuilderField } from './builder/builder-model.js';
import { previewOfFieldType } from './builder/preview-kind.js';

const b = ui.forms.builder;
const pf = ui.projectScheme.forms;

const FIELD_STATES: readonly FieldFormState[] = ['hidden', 'optional', 'required'];

export interface AttributeSystemInfo {
  label: string;
  preview: PreviewKind;
  multiline?: boolean;
}

/**
 * Хост формы атрибутов (#496, единое ядро; #468) для вида папки, типа проекта и
 * строки реестра: слоты атрибутов, системные строки, узлы дерева папок и блоки
 * структуры (`folder_tree_preview`, `starter_works`) живут в одном списке с
 * общими настройками (подпись, подсказка, ширина, высота).
 */
export function useAttributeHost(
  title: string,
  definitions: readonly CustomFieldDefinition[],
  systemInfo: ((key: string) => AttributeSystemInfo) | undefined,
  formulaHostKind: FormulaHostKind | null,
  fixedTop: ReactNode,
  readOnly: boolean,
  /** Ошибка сохранения — строка под листом; окно не закрывается. */
  error: string | null | undefined,
  onCreateField: (() => void) | undefined,
  options?: {
    allowProjectStructure?: boolean;
    folderTree?: ProjectFolderTree | null;
    /** Разрешены ли формулы в настройках слота (для `resource_type` — `false`, #470). */
    allowFormulas?: boolean;
  },
): FormBuilderHost<AttributeExtra> {
  const allowStructure = options?.allowProjectStructure === true;
  const allowFormulas = options?.allowFormulas !== false && formulaHostKind !== null;
  const folderTree = options?.folderTree ?? null;
  return useMemo(() => {
    const byId = new Map(definitions.map((definition) => [definition.id, definition]));
    const treeById = new Map((folderTree ?? []).map((node) => [node.id, node]));
    const interactiveNodes = allowStructure ? orderedInteractiveFolderNodes(folderTree) : [];

    const info = (key: string): BuilderFieldInfo => {
      const system = systemKeyOfAttributeKey(key);
      if (system !== null) {
        const entry = systemInfo?.(system);
        return {
          label: entry?.label ?? system,
          preview: entry?.preview ?? 'input',
          multiline: entry?.multiline,
          fixed: true,
          hideHint: true,
        };
      }
      const treeNodeId = treeNodeIdOfAttributeKey(key);
      if (treeNodeId !== null) {
        const node = treeById.get(treeNodeId);
        if (!node) {
          return {
            label: b.unknownFolderNode,
            preview: 'input',
            unknown: true,
            unknownHint: b.unknownFolderNodeHint,
          };
        }
        return {
          label: node.name,
          preview: previewKindOfFolderNode(node.mode),
        };
      }
      const fieldId = fieldIdOfAttributeKey(key);
      const definition = fieldId ? byId.get(fieldId) : undefined;
      if (!definition) return { label: b.unknownField, preview: 'input', unknown: true };
      return {
        label: definition.name,
        preview: previewOfFieldType(definition.type),
        multiline: definition.type === 'long_text',
      };
    };

    const catalog: BuilderOption[] = [
      ...definitions.map((definition) => ({
        key: attributeFieldKey(definition.id),
        label: definition.name,
        group: 'attribute' as const,
      })),
      ...interactiveNodes.map((node) => ({
        key: attributeFolderNodeKey(node.id),
        label: folderNodePaletteLabel(node, interactiveNodes, treeById),
        group: 'structure' as const,
      })),
    ];

    return {
      title,
      info,
      catalog,
      makeField: (key) => attributeField(key),
      required: (field) => field.extra.state === 'required',
      badges: (field) => (field.extra.state === 'hidden' ? [b.badgeHidden] : []),
      settings: (field, patch) => {
        const treeNodeId = treeNodeIdOfAttributeKey(field.key);
        if (treeNodeId !== null) {
          const node = treeById.get(treeNodeId);
          const parentName = node?.parentId ? (treeById.get(node.parentId)?.name ?? null) : null;
          return (
            <FolderNodeFieldSettings
              node={node}
              parentName={parentName}
              display={field.extra.display ?? 'chips'}
              readOnly={readOnly}
              onDisplay={(display) => patch({ extra: { display } })}
            />
          );
        }
        return (
          <AttributeFieldSettings
            field={field}
            definition={byId.get(fieldIdOfAttributeKey(field.key) ?? '')}
            hostKind={allowFormulas ? formulaHostKind : null}
            ownDefinitions={definitions}
            readOnly={readOnly}
            onState={(state) => patch({ extra: { state } })}
            onFormula={(formula) => patch({ extra: { formula: formula ?? undefined } })}
          />
        );
      },
      lockMode: null,
      fixedTop,
      footer: error ? (
        <p role="alert" className="px-2 text-xs text-danger">
          {error}
        </p>
      ) : null,
      ...(allowStructure
        ? {
            allowInterleavedBlocks: true,
            blocks: [
              {
                block: 'folder_tree_preview',
                label: pf.folderTreePreviewElement,
                preview: 'select' as const,
                layout: true,
              },
              {
                block: 'starter_works',
                label: pf.starterWorksElement,
                preview: 'people' as const,
                layout: true,
              },
            ],
            makeBlock: (block: string) => ({
              kind: 'block' as const,
              block,
              label: null,
              hint: null,
              extra: { decorId: newDecorId() },
            }),
            renderBlock: (block) => <ProjectStructureBlockPreview block={block.block} />,
          }
        : {}),
      ...(onCreateField ? { onCreateField } : {}),
      countsTowardFieldLimit: (key) => fieldIdOfAttributeKey(key) !== null,
      limits: {
        fields: 30,
        decor: FORM_LAYOUT_LIMITS.decor,
      },
    };
  }, [
    definitions,
    systemInfo,
    formulaHostKind,
    fixedTop,
    readOnly,
    error,
    onCreateField,
    title,
    allowStructure,
    allowFormulas,
    folderTree,
  ]);
}

function attributeField(key: string): BuilderField<AttributeExtra> {
  if (treeNodeIdOfAttributeKey(key) !== null) {
    return {
      kind: 'field',
      key,
      label: null,
      hint: null,
      width: 'full',
      extra: {},
    };
  }
  return {
    kind: 'field',
    key,
    label: null,
    hint: null,
    width: 'full',
    extra: { state: 'optional' },
  };
}

function AttributeFieldSettings({
  field,
  definition,
  hostKind,
  ownDefinitions,
  readOnly,
  onState,
  onFormula,
}: {
  field: BuilderField<AttributeExtra>;
  definition: CustomFieldDefinition | undefined;
  hostKind: FormulaHostKind | null;
  ownDefinitions: readonly CustomFieldDefinition[];
  readOnly: boolean;
  onState: (state: FieldFormState) => void;
  onFormula: (formula: FormulaNode | null) => void;
}) {
  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{ui.nodeKinds.form.stateTitle}</p>
        <SegmentedControl<FieldFormState>
          value={field.extra.state ?? 'optional'}
          disabled={readOnly}
          layout="grid"
          className="w-full"
          options={FIELD_STATES.map((value) => ({
            value,
            label: ui.nodeKinds.form.state[value],
          }))}
          onChange={onState}
        />
        <p className="text-xs text-muted-foreground">{ui.nodeKinds.form.stateHint}</p>
      </div>
      {definition && hostKind !== null ? (
        <PanelField label={ui.formulas.typeFormula.field} hint={ui.formulas.typeFormula.hint}>
          <TypeFormulaControl
            hostKind={hostKind}
            definition={definition}
            ownDefinitions={ownDefinitions}
            value={field.extra.formula ?? null}
            readOnly={readOnly}
            allowRelated
            onChange={onFormula}
          />
        </PanelField>
      ) : null}
    </>
  );
}
