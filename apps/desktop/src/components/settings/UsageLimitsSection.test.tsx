import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SetupPreferences } from "../../bindings";
import { DEFAULT_GENERAL } from "../../lib/setup";
import { type Preferences, withAction } from "./preferences";
import { AFTER_LIMIT, afterLimit, UsageLimitsSection } from "./UsageLimitsSection";

const saved = (another: boolean, wait: boolean) =>
  ({
    general: {
      ...DEFAULT_GENERAL,
      continue_on_another_account: another,
      wait_for_limit_reset: wait,
    },
  }) as SetupPreferences;

describe("when a usage limit stops a chat", () => {
  it("asks the person by default, and keeps what was chosen before Ghost could wait", () => {
    expect(afterLimit(DEFAULT_GENERAL).value).toBe("ask");
    expect(afterLimit(saved(true, false).general).value).toBe("account-ask");
    expect(afterLimit(saved(false, true).general).value).toBe("wait");
    expect(afterLimit(saved(true, true).general).value).toBe("account-wait");
  });

  it("saves both answers with every choice, so none leaves half of the last one behind", () => {
    for (const from of AFTER_LIMIT)
      for (const to of AFTER_LIMIT) {
        const before = saved(from.another_account, from.wait);
        const after = withAction(before, {
          type: "after_limit",
          another_account: to.another_account,
          wait: to.wait,
        });
        expect(afterLimit(after.general).value).toBe(to.value);
      }
  });

  it("is one row whose line says what the choice does", () => {
    for (const choice of AFTER_LIMIT) {
      const prefs = {
        saved: {},
        shown: saved(choice.another_account, choice.wait),
        change: () => {},
      } as unknown as Preferences;
      const html = renderToStaticMarkup(<UsageLimitsSection prefs={prefs} />);
      expect(html).toContain(choice.label);
      expect(html).toContain(choice.detail);
    }
  });
});
