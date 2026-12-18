import { ToastOutlet } from './toast-outlet';
import { Toasts } from './toasts';
import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { AtlasError } from './atlas-socket';
import { Subscription } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { BrainApi, type MainModelSettings } from './brain-api';

export const LIGHT_ACCENTS = [
  { id: 'green', label: 'Green' },
  { id: 'blue', label: 'Blue' },
  { id: 'yellow', label: 'Yellow' },
  { id: 'red', label: 'Red' },
  { id: 'violet', label: 'Violet' },
] as const;
export type LightAccent = typeof LIGHT_ACCENTS[number]['id'];

@Component({
  selector: 'app-settings',
  imports: [ToastOutlet, FormsModule],
  templateUrl: './settings.html',
  styleUrl: './settings.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Settings {
  private readonly toasts = inject(Toasts);
  readonly theme = input.required<string>();
  readonly showLightAccent = input.required<boolean>();
  readonly lightAccent = input.required<LightAccent>();
  readonly themeChange = output<string>();
  readonly lightAccentChange = output<string>();
  readonly lightAccents = LIGHT_ACCENTS;
  private readonly api = inject(BrainApi);
  private modelRequest?: Subscription;
  readonly modelSettings = signal<MainModelSettings | null>(null);
  readonly modelDraft = signal('');
  readonly modelLoading = signal(false);
  readonly saving = signal(false);
  readonly modelError = signal('');

  open(dialog: HTMLDialogElement) {
    if (dialog.open) return;
    this.modelError.set('');
    dialog.showModal();
    this.loadModel();
  }

  private loadModel() {
    this.modelLoading.set(true);
    this.modelSettings.set(null);
    this.modelDraft.set('');
    this.modelRequest?.unsubscribe();
    this.modelRequest = this.api.modelSettings().subscribe({
      next: settings => {
        this.modelSettings.set(settings);
        if (settings.current && settings.models.includes(settings.current)) this.modelDraft.set(settings.current);
        this.modelLoading.set(false);
      },
      error: () => {
        this.modelError.set('Atlas could not read the main model setting.');
        this.modelLoading.set(false);
      },
    });
  }

  saveModel() {
    const settings = this.modelSettings();
    const model = this.modelDraft();
    if (this.saving() || !settings?.writable || !settings.readable || !settings.models.includes(model) || model === settings.current) return;
    this.saving.set(true);
    this.modelError.set('');
    this.api.saveModel(model).subscribe({
      next: ({ current }) => {
        this.modelSettings.set({ ...settings, current });
        this.saving.set(false);
        this.toasts.success('Main model saved and verified.');
      },
      error: response => {
        this.saving.set(false);
        this.toasts.error(this.errorMessage(response, 'Atlas could not verify the main model save.'));
        this.loadModel();
      },
    });
  }

  private errorMessage(response: AtlasError, fallback: string) {
    return typeof response.error?.error === 'string' ? response.error.error : fallback;
  }
}
