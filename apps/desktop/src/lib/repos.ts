import { commands, type ProjectChatCreate, type RepoFolders, type StartChoices } from "../bindings";
import type { GitWorkspaceApi } from "./gitWorkspace";
import { settle } from "./ipc";

export const repoApi = {
  create: (request: ProjectChatCreate, start: StartChoices | null, folders: string[]) =>
    settle(commands.reposCreate(request, start, folders)),
  read: (chat: string) => settle(commands.repoFolders(chat)),
  select: (chat: string, ids: string[]) => settle(commands.repoSelect(chat, ids)),
  inspect: (chat: string, folder: string) => settle(commands.repoInspect(chat, folder)),
};

export function selectedRepos(value: RepoFolders) {
  return value.explicit ? value.choices.filter((folder) => value.selected.includes(folder.id)) : [];
}

export function inRepo(api: GitWorkspaceApi, folder: string): GitWorkspaceApi {
  const primaryOnly = async () => {
    throw new Error("Open the primary folder for this action.");
  };
  return {
    ...api,
    inspect: (chat) => repoApi.inspect(chat, folder),
    list: async () => [],
    initializePreview: primaryOnly,
    initializeApply: primaryOnly,
    isolationPreview: primaryOnly,
    isolationApply: primaryOnly,
    commitPreview: (chat, input) => settle(commands.repoCommitPreview(chat, folder, input)),
    commitApply: (chat, token) => settle(commands.repoCommitApply(chat, folder, token)),
    pushPreview: (chat) => settle(commands.repoPushPreview(chat, folder)),
    pushApply: (chat, token) => settle(commands.repoPushApply(chat, folder, token)),
  };
}
