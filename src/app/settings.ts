import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { BrainApi, type AtlasTransport, type MainModelSettings } from './brain-api';

@Component({
  selector: 'app-settings',
  imports: [FormsModule],
  templateUrl: './settings.html',
  styleUrl: './settings.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Settings {
  private readonly api = inject(BrainApi);
  private transportRequest?: Subscription;
  private modelRequest?: Subscription;
  readonly transportChanged = output<void>();
  readonly transport = signal<AtlasTransport | null>(null);
  readonly transportDraft = signal<AtlasTransport>('http');
  readonly modelSettings = signal<MainModelSettings | null>(null);
  readonly modelDraft = signal('');
  readonly modelLoading = signal(false);
  readonly saving = signal<'transport' | 'model' | null>(null);
  readonly transportStatus = signal('');
  readonly modelStatus = signal('');
  readonly transportError = signal('');
  readonly modelError = signal('');

  open(dialog: HTMLDialogElement) {
    if (dialog.open) return;
    this.transport.set(null);
    this.transportError.set('');
    this.modelError.set('');
    this.transportStatus.set('');
    this.modelStatus.set('');
    dialog.showModal();
    this.transportRequest?.unsubscribe();
    this.transportRequest = this.api.transportSettings().subscribe({
      next: ({ transport }) => {
        this.transport.set(transport);
        this.transportDraft.set(transport);
      },
      error: () => this.transportError.set('Atlas could not read the transport setting.'),
    });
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

  saveTransport() {
    const draft = this.transportDraft();
    if (this.saving() || !this.transport() || draft === this.transport()) return;
    this.saving.set('transport');
    this.transportError.set('');
    this.transportStatus.set('');
    this.api.saveTransport(draft).subscribe({
      next: ({ transport }) => {
        this.transport.set(transport);
        this.saving.set(null);
        this.transportStatus.set('Transport saved.');
        this.modelError.set('');
        this.modelStatus.set('');
        this.loadModel();
        this.transportChanged.emit();
      },
      error: response => {
        this.saving.set(null);
        this.transportError.set(this.errorMessage(response, 'Atlas could not save the transport.'));
      },
    });
  }

  saveModel() {
    const settings = this.modelSettings();
    const model = this.modelDraft();
    if (this.saving() || !settings?.writable || !settings.readable || !settings.models.includes(model) || model === settings.current) return;
    this.saving.set('model');
    this.modelError.set('');
    this.modelStatus.set('');
    this.api.saveModel(model).subscribe({
      next: ({ current }) => {
        this.modelSettings.set({ ...settings, current });
        this.saving.set(null);
        this.modelStatus.set('Main model saved and verified.');
      },
      error: response => {
        this.saving.set(null);
        this.modelError.set(this.errorMessage(response, 'Atlas could not verify the main model save.'));
        this.loadModel();
      },
    });
  }

  private errorMessage(response: HttpErrorResponse, fallback: string) {
    return typeof response.error?.error === 'string' ? response.error.error : fallback;
  }
}
