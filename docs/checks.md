# Project checks

A check is a command Ghost runs against a project's files. Tests, type checks and local builds are common choices. The status under an answer comes from the recorded command results.

## Add a check

1. Open the project’s menu and choose **Project settings**. You can also choose a project under **Settings > Chats > Project checks**.
2. Under **Checks**, choose **Add check** or review a suggested command. A suggestion taken from a repository stays inactive until you save it.
3. Give it a name, command and time limit. If the project has multiple folders, choose the one the command belongs to. Each command gets 10 minutes by default, adjustable from 1 to 240 minutes.
4. For manual runs, leave **Run after changes** off. Turn it on to run after an agent turn changes files.

Each project can have six checks. The row menu lets you edit, reorder or remove them. Removing one stops it if it is running.

**Only add commands you trust.** They run on your computer with your permissions and can execute code an agent just wrote. Ghost checks for changes to files that can define a command, including build scripts and package scripts. When review is required, inspect the changes in the project before choosing **Allow and run**. This precaution cannot catch everything a command might execute.

Only a person in the desktop window can add, change or approve commands. A connected agent, phone or bot with permission to run checks can request the checks already saved for that project.

## Run and inspect

In a chat’s More menu, choose **Checks** and then **Run checks**. The command palette also opens this dialog with **Run the checks**. Runs use the chat's working folder, including a separate worktree when the chat has one. The project's **Run all checks** action uses each configured folder.

A turn's result opens the checks for that turn. If checks ran more than once for a turn, the most recent result takes its place. A manual run without a turn stays in the chat’s Checks dialog. Older results open for reading, with **Latest checks** leading back to the current actions. **Run again** repeats the checks from that run that still exist. **Run checks** runs all checks for this folder. **Show** opens the saved output. **Show in terminal** takes you to the command while its tab is still available in this chat. **Stop** ends a running check. A stopped or timed-out check never counts as a pass.

## Save a picture of a local page

On Windows and Linux, open your project in the browser beside the chat. You can open the address of your Run command there. The page must be ready on localhost, 127.0.0.1 or [::1] with an explicit port of 1024 or higher. In the chat’s **Checks** dialog, review the displayed address and turn on **Save pictures after checks**. This switch appears only with an eligible page.

A picture can include private information visible in the tab. With permission, Ghost can save the visible part after a passed or failed run. Click its thumbnail to inspect or zoom. Ghost skips a picture if the check changes, a failure is already going back to the agent or the page moves during capture. Ghost never opens a page in the background to take the picture.

Only the person using the desktop app can enable pictures. Permission is limited to that profile, chat, tab, scheme, host and port for up to one hour. It ends when you switch tabs, leave that site, close the tab, turn the browser off or quit Ghost. Turn the switch off earlier to stop new captures. Ghost keeps up to five pictures per chat and sixty per profile on the computer. The check result shared with a bot or sent back to an agent excludes the image. The browser on macOS and the headless server do not take check pictures.

## Follow up on a failure

A check that needs a decision appears under **Needs you** in the sidebar. Select it to read the results. When an agent can try again automatically, the chat row shows the failure without asking you to step in.

- **Ask to fix** gives this chat the end of the failed run’s output. Review the output before sharing it.
- **Send failures back** in Project settings lets Ghost do that after an automatic check fails. It starts at **Never**. Choose one to five attempts for the project.
- **Keep working until checks pass** in a chat’s Checks dialog watches the pull request for its branch. Turning it on can let the agent make fixes and Ghost commit and push them to that branch. Turn it off in the same dialog.

`node apps/desktop/scripts/check-project-checks.mjs` exercises these controls against simulated command responses. It cannot start a real command, agent or GitHub job.
