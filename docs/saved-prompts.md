# Saved prompts

Use **+** next to a message and choose **Save as a prompt**. A bookmark beside a sent
message saves its words too. Give the prompt a name and check the text. It does not carry
attachments or anything outside that text. Review pasted keys and personal details before
you save or export a prompt.

**Only in this project** keeps the prompt out of other projects. It stays in Ghost's profile
database. Nothing goes in version control. Check **Include agent and settings** to remember
the agent, model, thinking and speed. Access has a separate switch. New chat shows these
choices before you send. A chat already open offers to apply changes.

Choose **Saved prompts** in the plus menu, start with `/` and part of a name, or search for
"Saved prompt" in the command palette. Ghost inserts text in the message box. You can
undo it. Select a blank like `{file}` or `{what should change}` with Tab. Shift+Tab goes
back. If you leave a blank, Enter warns once. Press Enter again to leave its value out.

Blank names take up to 40 letters, numbers, spaces, dots, underscores or hyphens. Leave
no space inside either brace. Write `{{file}}` for a literal `{file}`. JSON, `{ return x }`
and `${name}` stay as written. Values go in once. They do not create more blanks.

## Library

Under **Settings → Chats → Saved prompts**, edit, duplicate or delete a prompt. Undo
returns the last prompt you deleted while the page is open. The prompts used most often
appear first. To share one, choose **Export Markdown**. The file has a heading with the
name and a message up to 32 KB. It carries no settings or access level. To import, use the
menu beside the section title and check the message before saving.

Schedules and automations can use a saved prompt too. Fill the blanks and review the
text before inserting it. The schedule or automation keeps its own agent and permissions.
