import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { createJsonNode, type JsonNode } from './jsonview';

@Component({
  selector: 'atlas-json-tree',
  imports: [NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-container *ngTemplateOutlet="entry; context: { $implicit: root(), top: true }" />
    <ng-template #entry let-node let-top="top">
      @if (node.expandable) {
        <details #branch [open]="isOpen(node, top)" (toggle)="setOpen(node, branch.open)">
          <summary>
            @if (node.label) { <span>{{ node.label }}: </span> }
            <span class="value collection">{{ node.summary }}</span>
          </summary>
          @if (isOpen(node, top)) {
            <div class="children">
              @for (child of node.children(); track child) {
                <ng-container *ngTemplateOutlet="entry; context: { $implicit: child, top: false }" />
              }
            </div>
          }
        </details>
      } @else {
        <div class="leaf">
          @if (node.label) { <span>{{ node.label }}: </span> }
          <span class="value" [class]="node.type">{{ node.summary }}</span>
        </div>
      }
    </ng-template>
  `,
  styles: `
    :host {
      display: block;
      margin-block: 6px;
      padding: 6px 10px;
      min-inline-size: 0;
      overflow: auto;
      background: var(--surface, transparent);
      border: 1px solid var(--border, currentColor);
      border-radius: 6px;
      font-family: inherit;
      font-size: .75rem;
      overflow-wrap: anywhere;
    }
    details { margin: 0; }
    details > summary {
      padding: 4px 2px;
      border: 0;
      cursor: pointer;
    }
    summary:focus-visible { outline: 2px solid var(--accent, currentColor); outline-offset: -2px; }
    .children { margin-inline-start: .65rem; padding-inline-start: .45rem; border-inline-start: 1px solid var(--border, currentColor); }
    .leaf { padding: 3px 2px 3px 1em; }
    .value { color: var(--muted, currentColor); }
    .string { color: var(--accent, currentColor); }
  `,
})
export class JsonTree {
  readonly value = input.required<unknown>();
  readonly root = computed(() => createJsonNode(this.value()));
  private readonly expanded = new WeakMap<JsonNode, boolean>();

  isOpen(node: JsonNode, top: boolean): boolean {
    return this.expanded.get(node) ?? top;
  }

  setOpen(node: JsonNode, open: boolean): void {
    this.expanded.set(node, open);
  }
}
