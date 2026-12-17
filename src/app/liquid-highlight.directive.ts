import { afterNextRender, DestroyRef, Directive, ElementRef, inject, NgZone } from '@angular/core';

// One delegated listener covers controls rendered by all Atlas components.
@Directive({ selector: '[appLiquidHighlight]' })
export class LiquidHighlight {
  constructor() {
    const root = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const zone = inject(NgZone);
    const destroy = inject(DestroyRef);
    afterNextRender(() => zone.runOutsideAngular(() => {
      const motion = window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
      const controller = new AbortController();
      let frame = 0;
      root.addEventListener('pointermove', event => {
        if (!motion.matches || event.pointerType !== 'mouse' || !(event.target instanceof Element)) return;
        const control = event.target.closest<HTMLElement>('button:not(:disabled,[aria-disabled=true]), summary, input:is([type=button],[type=submit],[type=reset]):not(:disabled)');
        if (!control) return;
        cancelAnimationFrame(frame);
        const { clientX, clientY } = event;
        frame = requestAnimationFrame(() => {
          if (!control.isConnected) return;
          const rect = control.getBoundingClientRect();
          control.style.setProperty('--lg-x', `${clientX - rect.left}px`);
          control.style.setProperty('--lg-y', `${clientY - rect.top}px`);
        });
      }, { passive: true, signal: controller.signal });
      destroy.onDestroy(() => {
        controller.abort();
        cancelAnimationFrame(frame);
      });
    }));
  }
}
