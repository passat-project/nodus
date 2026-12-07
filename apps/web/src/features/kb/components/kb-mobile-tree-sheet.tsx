import { ui, type KbTreeItem } from '@nodus/contracts';

import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { KbTree } from './kb-tree.js';

const noop = () => undefined;

/** Read-only дерево разделов Базы знаний для мобильного экрана чтения (#1283). */
export function KbMobileTree({
  spaceId,
  items,
  selectedPageId,
  onSelectPage,
}: {
  spaceId: string;
  items: readonly KbTreeItem[];
  selectedPageId: string | null;
  onSelectPage: (pageId: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <KbTree
        spaceId={spaceId}
        items={items}
        selectedPageId={selectedPageId}
        canEdit={false}
        includeArchived={false}
        onToggleArchived={noop}
        onSelectPage={onSelectPage}
        onCreateNode={noop}
        onRename={noop}
        onTogglePin={noop}
        onArchive={noop}
        onRestore={noop}
        onDelete={noop}
        onMove={noop}
      />
    </div>
  );
}

/** Мобильная шторка «Разделы» Базы знаний (#1283). */
export function KbMobileTreeSheet({
  open,
  onOpenChange,
  spaceId,
  items,
  selectedPageId,
  onSelectPage,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaceId: string;
  items: readonly KbTreeItem[];
  selectedPageId: string | null;
  onSelectPage: (pageId: string) => void;
}) {
  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={ui.mobile.kb.sections}
      noBodyScroll
      className="h-[80dvh]"
    >
      <KbMobileTree
        spaceId={spaceId}
        items={items}
        selectedPageId={selectedPageId}
        onSelectPage={(id) => {
          onSelectPage(id);
          onOpenChange(false);
        }}
      />
    </AdaptiveSheet>
  );
}
