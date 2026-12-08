import type { FolderTreeNode, NodeKind } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';

const SETUP_VALUE = '__setup';

/** Селект разрешённых узлов дерева папок для текущего уровня (#468 п.3). */
export function NodeTreeNodeSelect({
  treeOptions,
  kinds,
  value,
  onChange,
}: {
  treeOptions: readonly FolderTreeNode[];
  kinds: readonly NodeKind[];
  value: string;
  onChange: (treeNodeId: string) => void;
}) {
  if (treeOptions.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">{ui.projectScheme.tree.noAllowedChildren}</p>
    );
  }
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-8 w-full" aria-label={ui.projectScheme.tree.treeNodeLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {treeOptions.map((node) => {
          const kind = kinds.find((entry) => entry.id === node.kindId);
          return (
            <SelectItem key={node.id} value={node.id}>
              {kind ? (
                <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 rounded" />
              ) : null}
              {node.name}
              {kind && kind.name !== node.name ? ` (${kind.name})` : ''}
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

/** Селект вида папки в окне создания (#556): вид — ПЕРВЫМ полем; значок +
 *  имя, внизу списка — «Настроить виды папок» (право `project.setup.manage`). */
export function NodeKindSelect({
  kinds,
  value,
  canSetup,
  onChange,
  onSetup,
}: {
  kinds: NodeKind[];
  value: string;
  canSetup: boolean;
  onChange: (id: string) => void;
  onSetup: () => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => (next === SETUP_VALUE ? onSetup() : onChange(next))}
    >
      <SelectTrigger aria-label={ui.structure.nodeKind} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {kinds.map((kind) => (
          <SelectItem key={kind.id} value={kind.id}>
            <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 rounded" />
            {kind.name}
          </SelectItem>
        ))}
        {canSetup ? (
          <>
            <SelectSeparator />
            <SelectItem value={SETUP_VALUE}>{ui.structure.configureKinds}</SelectItem>
          </>
        ) : null}
      </SelectContent>
    </Select>
  );
}
