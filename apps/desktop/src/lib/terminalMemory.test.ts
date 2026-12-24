import { describe, expect, it } from "vitest";
import { parseRemembered, parseShells, rememberedNames } from "./terminalMemory";

const NOW = 1_800_000_000_000;

describe("a remembered terminal panel", () => {
  it("reads the shells, names and Run it kept, and nothing malformed or stale", () => {
    const text = JSON.stringify({
      tabs: [
        { kind: "shell", shell: "power_shell", title: "PowerShell", named: false },
        { kind: "shell", shell: "login", title: "Your shell (bash)", named: false },
        { kind: "shell", shell: "fish", title: "Unknown shell", named: false },
        { kind: "shell", shell: "bash", title: "x".repeat(41), named: true },
        { kind: "run" },
        { kind: "command", program: "rm" },
        null,
      ],
      open: true,
      savedAt: NOW - 1000,
    });
    expect(parseRemembered(text, NOW)).toEqual({
      tabs: [
        { kind: "shell", shell: "power_shell", title: "PowerShell", named: false },
        { kind: "shell", shell: "login", title: "Your shell (bash)", named: false },
        { kind: "run" },
      ],
      open: true,
      savedAt: NOW - 1000,
    });
    for (const bad of [null, "", "{", "[]", JSON.stringify({ tabs: [], savedAt: NOW })])
      expect(parseRemembered(bad, NOW), String(bad)).toBeNull();
    // A month later the offer is gone.
    const old = JSON.stringify({
      tabs: [{ kind: "run" }],
      open: false,
      savedAt: NOW - 31 * 86_400_000,
    });
    expect(parseRemembered(old, NOW)).toBeNull();
  });

  it("reads the computer's shells by name, each once, and nothing it does not know", () => {
    const text = JSON.stringify([
      { id: "power_shell", label: "PowerShell", program: "powershell.exe" },
      { id: "fish", label: "Fish" },
      { id: "bash", label: "" },
      { id: "pwsh", label: "x".repeat(41) },
      { id: "wsl" },
      null,
      { id: "power_shell", label: "PowerShell" },
      { id: "command_prompt", label: "Command Prompt" },
    ]);
    // Never a program: what a shell runs is for Rust to say.
    expect(parseShells(text)).toEqual([
      { id: "power_shell", label: "PowerShell" },
      { id: "command_prompt", label: "Command Prompt" },
    ]);
    for (const bad of [null, "", "{", "{}", "[1]"])
      expect(parseShells(bad), String(bad)).toEqual([]);
  });

  it("names what it offers in a sentence", () => {
    expect(rememberedNames([{ kind: "run" }])).toBe("Run");
    expect(
      rememberedNames([
        { kind: "shell", shell: "power_shell", title: "PowerShell", named: false },
        { kind: "shell", shell: "command_prompt", title: "Tests", named: true },
        { kind: "run" },
      ]),
    ).toBe("PowerShell, Tests and Run");
  });
});
