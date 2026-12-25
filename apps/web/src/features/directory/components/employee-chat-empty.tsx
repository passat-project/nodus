import type { ReactNode } from 'react';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';

/** Центрированная заглушка пустого/недоступного личного чата в карточке сотрудника. */
export function EmployeeChatEmpty({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center bg-chat-zone">
      <Empty>
        <EmptyTitle>{title}</EmptyTitle>
        {action}
      </Empty>
    </div>
  );
}
