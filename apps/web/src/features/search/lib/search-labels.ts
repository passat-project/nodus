import {
  BookOpen,
  FileText,
  Folder,
  FolderOpen,
  ListTodo,
  Mail,
  MessageSquare,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { SearchSourceType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/** Порядок типов в панели фильтров поиска (#952, #1208, #1395, #1833). */
export const SEARCH_TYPE_ORDER: readonly SearchSourceType[] = [
  'task',
  'letter',
  'message',
  'project',
  'project_node',
  'file',
  'employee',
  'kb_page',
];

const ICONS: Record<SearchSourceType, LucideIcon> = {
  task: ListTodo,
  letter: Mail,
  message: MessageSquare,
  project: FolderOpen,
  project_node: Folder,
  file: FileText,
  employee: Users,
  kb_page: BookOpen,
};

export function searchTypeIcon(type: SearchSourceType): LucideIcon {
  return ICONS[type];
}

export function searchTypeLabel(type: SearchSourceType): string {
  return ui.search.types[type];
}
