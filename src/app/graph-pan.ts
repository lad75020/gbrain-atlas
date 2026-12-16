import { computed, Directive, ElementRef, inject, Input, OnDestroy, signal } from '@angular/core';

const DRAG_THRESHOLD = 5;

@Directive({
  selector: 'svg[atlasGraphPan]',
  exportAs: 'atlasGraphPan',
  host: {
    '[class.graph-pannable]': 'atlasGraphPan',
    '[class.graph-panning]': 'dragging()',
    '(pointerdown)': 'start($event)',
    '(lostpointercapture)': 'end($event)',
  },
})
export class GraphPan implements OnDestroy {
  private readonly svg = inject<ElementRef<SVGSVGElement>>(ElementRef).nativeElement;
  private readonly offset = signal({ x: 0, y: 0 });
  private gesture?: {
    pointerId: number;
    clientX: number;
    clientY: number;
    origin: { x: number; y: number };
    listeners: AbortController;
  };
  private draggedPointer?: number;
  private enabled = false;
  readonly dragging = signal(false);
  readonly transform = computed(() => {
    const { x, y } = this.offset();
    return x || y ? `translate(${x} ${y})` : null;
  });

  @Input()
  set atlasGraphPan(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.reset();
  }
  get atlasGraphPan() { return this.enabled; }

  constructor() {
    this.svg.addEventListener('click', this.suppressDragClick, true);
  }

  start(event: PointerEvent) {
    if (!this.enabled || event.pointerType !== 'mouse' || event.button !== 0 || !event.isPrimary) return;
    this.finish();
    this.draggedPointer = undefined;

    const listeners = new AbortController();
    this.gesture = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      origin: this.offset(),
      listeners,
    };
    const { ownerDocument } = this.svg;
    const options = { capture: true, signal: listeners.signal };
    ownerDocument.addEventListener('pointermove', this.move, options);
    ownerDocument.addEventListener('pointerup', this.end, options);
    ownerDocument.addEventListener('pointercancel', this.end, options);
    ownerDocument.defaultView?.addEventListener('blur', this.finish, options);
  }

  private readonly move = (event: PointerEvent) => {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (!(event.buttons & 1)) {
      this.finish();
      return;
    }

    const dx = event.clientX - gesture.clientX;
    const dy = event.clientY - gesture.clientY;
    if (!this.dragging() && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;

    const inverse = this.svg.getScreenCTM()?.inverse();
    if (!inverse) return;
    // Apply the inverse's linear part to the screen delta, so its translation cancels.
    const x = gesture.origin.x + inverse.a * dx + inverse.c * dy;
    const y = gesture.origin.y + inverse.b * dx + inverse.d * dy;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    if (!this.dragging()) {
      this.draggedPointer = event.pointerId;
      this.svg.setPointerCapture(event.pointerId);
      this.dragging.set(true);
    }
    this.offset.set({ x, y });
  };

  readonly end = (event: PointerEvent) => {
    if (event.pointerId === this.gesture?.pointerId) this.finish();
  };

  private readonly finish = () => {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    gesture.listeners.abort();
    this.dragging.set(false);
    if (this.svg.hasPointerCapture(gesture.pointerId)) {
      this.svg.releasePointerCapture(gesture.pointerId);
    }
  };

  private readonly suppressDragClick = (event: MouseEvent) => {
    // Capture can be lost before click dispatch. Keep the guard until the click or next mouse press.
    if (this.draggedPointer === undefined || event.detail === 0 || event.button !== 0) return;
    if ('pointerType' in event && event.pointerType !== 'mouse') return;
    if ('pointerId' in event && event.pointerId !== this.draggedPointer) return;
    this.draggedPointer = undefined;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  reset() {
    this.finish();
    this.offset.set({ x: 0, y: 0 });
  }

  ngOnDestroy() {
    this.finish();
    this.svg.removeEventListener('click', this.suppressDragClick, true);
  }
}
