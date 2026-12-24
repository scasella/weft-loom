import { type ReactNode, useEffect, useRef } from "react";

/** Native <dialog>: the browser supplies the focus trap, Esc and inertness. */
export function Modal({ label, onClose, className, children }: { label: string; onClose: () => void; className: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    const before = document.activeElement as HTMLElement | null;
    d.showModal();
    // Focus the dialog itself, not its close button, unless a field asked for focus.
    if (!d.querySelector("input:focus")) d.focus({ preventScroll: true });
    return () => {
      d.close();
      before?.focus?.({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label={label}
      className={`pop text-ink outline-none backdrop:bg-black/25 ${className}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
    >
      {children}
    </dialog>
  );
}
