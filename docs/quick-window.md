# Quick window

Turn on **Quick window** in Settings under General. With Ghost running, press Ctrl+Alt+Space on Windows or an X11 desktop, or Option+Space on a Mac. If the keys are taken, select the shortcut and press a new combination. Try Ctrl+Shift and a letter, or Command+Shift and a letter on macOS. Ghost keeps the previous binding if registration fails. Ctrl+Alt with a letter is reserved for typing on keyboards with AltGr.

The small window opens on the screen under the pointer. Choose a project or **No folder**, select an agent and write or dictate a message. The window remembers its last destination for this profile. A busy project folder refuses the send, so you can pick another and keep the message.

- Enter sends and shows **Open** for two seconds. Ctrl+Enter or Command+Enter sends and opens the new chat.
- Shift+Enter starts another line.
- Escape hides the window and keeps the unsent draft while that window stays loaded. Leaving the window also hides it.
- The screen button or Ctrl+Shift+P (Command+Shift+P on a Mac) hides the quick window briefly and takes a picture of that display. **Crop screen** lets you drag over the part to keep. Remove it before sending if it includes anything private. On macOS you may need to allow Screen Recording. A refusal leaves the composer available.

## Boundaries

The shortcut is off by default. Only the desktop settings page can request a new binding. Switching profiles, turning the shortcut off or quitting drops the quick window. The webview can listen for events and use a short list of native commands. It cannot send to an existing chat or supply local attachment paths. Screen capture and sending check that the window is focused and belongs to the active profile. Screen pictures stay in memory until sent, then use the ordinary attachment pipeline.

Windows uses the desktop notification state to avoid interrupting exclusive full-screen games. X11 uses the root window for capture. Global registration is unavailable in Wayland sessions, so Ghost disables the switch there.

## Local checks

Run `node apps/desktop/scripts/check-quick.mjs` for the browser fixture. It exercises both appearances, typing, sending, hidden drafts, the attachment and crop flow with a generated picture, refusal and changing keys. The Rust tests check validation and the secondary window's command boundary. The real desktop still needs a local test of OS registration, warm focus, display scaling, permission prompts, focus restoration and switching profiles.
