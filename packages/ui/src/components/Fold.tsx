// A collapsible section of a side panel: its default open or folded, the reader's choice remembered per section
// in this browser.

import { useState, type ReactNode } from "react";

const keyOf = (id: string) => `slayer.fold.${id}`;

export function Fold({ id, title, defaultOpen, className, children }: {
  /** remembers the choice: one id per kind of section */
  id: string; title: ReactNode; defaultOpen: boolean; className?: string; children: ReactNode;
}) {
  const [open, setOpen] = useState(() => {
    try { const v = localStorage.getItem(keyOf(id)); return v === null ? defaultOpen : v === "1"; } catch { return defaultOpen; }
  });
  return (
    <details className={className ? `fold ${className}` : "fold"} open={open} onToggle={(e) => {
      const o = (e.currentTarget as HTMLDetailsElement).open;
      if (o === open) return;
      setOpen(o);
      try { localStorage.setItem(keyOf(id), o ? "1" : "0"); } catch { /* not remembered */ }
    }}>
      <summary>{title}</summary>
      {children}
    </details>
  );
}
