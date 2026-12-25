import type { TaskDetail } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { DRAWER_WIDTH_TRANSITION } from '../../../shared/ui/panel/drawer-motion.js';
import { TaskAboutDrawer } from './task-about-drawer.js';

/** Выдвижная обёртка панели «О задаче» для карточки задачи (вынесена ради I5 ≤ 300 строк). */
export function TaskAboutSlot({
  open,
  mounted,
  animateWidth,
  width,
  task,
  onJumpToChat,
  onClose,
}: {
  open: boolean;
  mounted: boolean;
  animateWidth: boolean;
  width: number;
  task: TaskDetail;
  onJumpToChat?: () => void;
  onClose: () => void;
}) {
  return (
    <div
      aria-hidden={!open}
      inert={!open}
      className={cn('h-full shrink-0 overflow-hidden', animateWidth && DRAWER_WIDTH_TRANSITION)}
      style={{ width: open ? width : 0 }}
    >
      <div className="h-full" style={{ width }}>
        {mounted ? (
          <TaskAboutDrawer
            key={task.id}
            task={task}
            open={open}
            onJumpToChat={onJumpToChat}
            onClose={onClose}
          />
        ) : null}
      </div>
    </div>
  );
}
