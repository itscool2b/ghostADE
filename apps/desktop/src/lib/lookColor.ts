import { GRAPHITE_LIGHT_COLORS } from "@ghost/ui/graphite";

/**
 * A colour of the look in effect as `rgb()`, for what no stylesheet reaches: a mark drawn into a
 * picture, or into a page of the browser pane.
 */
export function lookColor(name: keyof typeof GRAPHITE_LIGHT_COLORS): string {
  const otherwise = GRAPHITE_LIGHT_COLORS[name];
  if (typeof document === "undefined") return otherwise;
  const probe = document.createElement("span");
  probe.style.color = `var(--g-${name})`;
  probe.style.display = "none";
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return /^rgba?\(/.test(value) ? value : otherwise;
}
