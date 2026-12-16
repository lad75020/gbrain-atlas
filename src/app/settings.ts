import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { BrainApi, type MainModelSettings } from './brain-api';

@Component({
  selector: 'app-settings',
  imports: [FormsModule],
  templateUrl: './settings.html',
  styleUrl: './settings.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Settings {
  private readonly api = inject(BrainApi);
  private modelRequest?: Subscription;
  readonly modelSettings = signal<MainModelSettings | null>(null);
  readonly modelDraft = signal('');
  readonly modelLoading = signal(false);
  readonly saving = signal(false);
  readonly modelStatus = signal('');
  readonly modelError = signal('');

  open(dialog: HTMLDialogElement) {
    if (dialog.open) return;
    this.modelError.set('');
    this.modelStatus.set('');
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
    this.modelStatus.set('');
    this.api.saveModel(model).subscribe({
      next: ({ current }) => {
        this.modelSettings.set({ ...settings, current });
        this.saving.set(false);
        this.modelStatus.set('Main model saved and verified.');
      },
      error: response => {
        this.saving.set(false);
        this.modelError.set(this.errorMessage(response, 'Atlas could not verify the main model save.'));
        this.loadModel();
      },
    });
  }

  private errorMessage(response: HttpErrorResponse, fallback: string) {
    return typeof response.error?.error === 'string' ? response.error.error : fallback;
  }
}
