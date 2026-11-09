import type { ReactNode } from "react";

/** An in-page confirmation (never window.confirm). */
export function ConfirmDialog({ title, confirm, cancel, onConfirm, onCancel, children, confirmDisabled }: {
  title: string; confirm: string; cancel: string; onConfirm: () => void; onCancel: () => void; children: ReactNode;
  /** e.g. while the dialog's content is still loading */
  confirmDisabled?: boolean;
}) {
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <h3 id="confirm-title">{title}</h3>
        <div className="dialog-body">{children}</div>
        <div className="dialog-buttons">
          <button disabled={confirmDisabled} onClick={onConfirm}>{confirm}</button>
          <button autoFocus onClick={onCancel}>{cancel}</button>
        </div>
      </div>
    </div>
  );
}
