import type { ReactNode } from "react";

/** An in-page confirmation (never window.confirm). */
export function ConfirmDialog({ title, confirm, cancel, onConfirm, onCancel, children, confirmDisabled, danger }: {
  title: string; confirm: string; cancel: string; onConfirm: () => void; onCancel: () => void; children: ReactNode;
  /** e.g. while the dialog's content is still loading */
  confirmDisabled?: boolean;
  /** a dangerous, policy-breaking action: drawn in red */
  danger?: boolean;
}) {
  return (
    <div className="dialog-backdrop">
      <div className={danger ? "dialog danger" : "dialog"} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <h3 id="confirm-title">{title}</h3>
        <div className="dialog-body">{children}</div>
        <div className="dialog-buttons">
          <button className={danger ? "danger" : undefined} disabled={confirmDisabled} onClick={onConfirm}>{confirm}</button>
          <button autoFocus onClick={onCancel}>{cancel}</button>
        </div>
      </div>
    </div>
  );
}
