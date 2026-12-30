import {
  type ChatSummary,
  commands,
  type SeveralAction,
  type SeveralReport,
  type SeveralTask,
  type WorkspaceChat,
} from "../bindings";
import { settle } from "./ipc";

export interface SeveralApi {
  create(task: SeveralTask): Promise<SeveralReport>;
  act(group: string, action: SeveralAction): Promise<SeveralReport>;
}
export const severalApi: SeveralApi = {
  create: (task) => settle(commands.severalCreate(task)),
  act: (group, action) => settle(commands.severalAction(group, action)),
};
export function membersOf(
  group: string,
  items: readonly WorkspaceChat[] | undefined,
  live: ReadonlyMap<string, ChatSummary>,
): ChatSummary[] {
  return (items ?? [])
    .filter((item) => !item.archived && item.marks?.group === group)
    .map((item) => live.get(item.chat.id) ?? item.chat)
    .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
}
