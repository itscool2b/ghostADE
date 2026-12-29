import type { ReactNode } from "react";

/** What failed and what warns lead with one mark each, as they do on the desktop. */
const MARKS = {
  danger: "M8 5v3.4M8 11h.01M14.2 8A6.2 6.2 0 1 1 1.8 8a6.2 6.2 0 0 1 12.4 0Z",
  warning:
    "M8 6.4v2.9M8 11.5h.01M6.9 2.9 1.8 11.8a1.2 1.2 0 0 0 1 1.8h10.4a1.2 1.2 0 0 0 1-1.8L9.1 2.9a1.2 1.2 0 0 0-2.2 0Z",
} as const;

/** Something to know before going on: a plain card whose mark alone carries the colour. */
export function Notice({
  tone,
  role,
  className,
  action,
  children,
}: {
  readonly tone: keyof typeof MARKS;
  readonly role?: "alert" | "status";
  readonly className?: string;
  /** The one thing to do about it, under its words. */
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className={className ? `g-notice ${className}` : "g-notice"} data-tone={tone} role={role}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d={MARKS[tone]}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <div>
        {children}
        {action}
      </div>
    </div>
  );
}
