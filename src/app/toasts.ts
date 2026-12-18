import { signal, type WritableSignal } from '@angular/core';

type ToastKind = 'success' | 'error';

interface Toast {
  readonly id: number;
  readonly kind: ToastKind;
  readonly message: string;
  readonly dialog: HTMLDialogElement | null;
}

export class Toasts {
  private nextId = 0;
  private readonly entries = signal<Toast[]>([]);
  readonly items = this.entries.asReadonly();

  success(message: string) {
    this.show('success', message);
  }

  error(message: string, recovery?: WritableSignal<string>) {
    recovery?.set(message);
    this.show('error', message);
  }

  private show(kind: ToastKind, message: string) {
    const doc = globalThis.document;
    const dialog = doc?.activeElement?.closest<HTMLDialogElement>('dialog:modal')
      ?? doc?.querySelector<HTMLDialogElement>('dialog:modal') ?? null;
    const id = this.nextId++;
    const release = () => this.entries.update(items => items.map(item =>
      item.id === id ? { ...item, dialog: null } : item));
    dialog?.addEventListener('close', release, { once: true });
    this.entries.update(items => [...items, { id, kind, message, dialog }]);
    setTimeout(() => {
      dialog?.removeEventListener('close', release);
      this.entries.update(items => items.filter(item => item.id !== id));
    }, 5000);
  }
}
