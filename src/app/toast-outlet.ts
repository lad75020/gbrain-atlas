import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Toasts } from './toasts';

@Component({
  selector: 'atlas-toast-outlet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div role="status" aria-atomic="false">
      @for (toast of successes(); track toast.id) {
        <div class="toast success">{{ toast.message }}</div>
      }
    </div>
    <div role="alert" aria-atomic="false">
      @for (toast of failures(); track toast.id) {
        <div class="toast error">{{ toast.message }}</div>
      }
    </div>
  `,
  styles: `
    :host {
      position: fixed;
      inset: 12px auto auto 12px;
      z-index: 1000;
      /* Filtered dialogs establish the containing block for fixed descendants. */
      inline-size: min(25rem, calc(100% - 24px));
      pointer-events: none;
    }
    .toast {
      margin-block-end: 8px;
      padding: 10px 14px;
      border: 1px solid;
      border-radius: 6px;
      font-size: .875rem;
      line-height: 1.45;
      overflow-wrap: anywhere;
      box-shadow: 0 4px 16px #0003;
    }
    .success { background: #e0f5e6; border-color: #83b398; color: #174b33; }
    .error { background: #fce4e2; border-color: #c49387; color: #792d26; }
  `,
})
export class ToastOutlet {
  private readonly toasts = inject(Toasts);
  readonly dialog = input<HTMLDialogElement | null>(null);
  private readonly items = computed(() => this.toasts.items().filter(item => item.dialog === this.dialog()));
  readonly successes = computed(() => this.items().filter(item => item.kind === 'success'));
  readonly failures = computed(() => this.items().filter(item => item.kind === 'error'));
}
