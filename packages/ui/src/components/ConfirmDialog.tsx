import type { ReactNode } from "react";

/** An in-page confirmation (never window.confirm). */
export function ConfirmDialog({ title, confirm, cancel, onConfirm, onCancel, children }: {
  title: string; confirm: string; cancel: string; onConfirm: () => void; onCancel: () => void; children: ReactNode;
}) {
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <h3 id="confirm-title">{title}</h3>
        <p>{children}</p>
        <div className="dialog-buttons">
          <button onClick={onConfirm}>{confirm}</button>
          <button autoFocus onClick={onCancel}>{cancel}</button>
        </div>
      </div>
    </div>
  );
}
