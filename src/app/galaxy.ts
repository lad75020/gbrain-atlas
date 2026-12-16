import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, input, output, viewChild } from '@angular/core';
import { galaxyLayout, projectGalaxy } from './galaxy-layout';
import type { Graph, Page } from './models';

@Component({
  selector: 'atlas-galaxy', changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header><strong>Knowledge galaxy</strong><span>{{ scene().nodes.length }} pages · {{ scene().edges.length }} connections</span></header>
    <canvas #surface tabindex="0" aria-label="Knowledge galaxy. Drag or use arrow keys to orbit. Select a sphere to inspect its page." (keydown)="key($event)" (pointerdown)="down($event)" (pointermove)="move($event)" (pointerup)="up($event)" (pointercancel)="drag = null"></canvas>
    <footer><span>Larger spheres have more neighbors</span><span>Drag to orbit · tap to inspect</span>
      <button aria-label="Zoom out" (click)="magnify(.8)">−</button><button aria-label="Zoom in" (click)="magnify(1.25)">+</button><button (click)="reset()">Reset view</button>
      <select aria-label="Inspect a galaxy page" (change)="pick($any($event.target))"><option value="">Inspect a page…</option>@for (n of scene().nodes; track n.page) { <option [value]="$index">{{ n.page.title || n.page.slug }} · {{ n.degree }} neighbors</option> }</select>
    </footer>
    <ul aria-label="Page type colors">
      @for (entry of colors(); track entry[0]) { <li><i [style.background]="entry[1]" aria-hidden="true"></i>{{ entry[0] }}</li> }
    </ul>`,
  styles: [`:host{display:block;overflow:hidden;background:#090e1b;color:#e1e9f5;border:1px solid #405161;border-radius:12px}header,footer,ul{display:flex;align-items:center;flex-wrap:wrap;gap:.65rem;padding:.8rem 1rem}header{justify-content:space-between}span,li{font-size:.82rem;color:#b9c7db}ul{margin:0;border-top:1px solid #405161;list-style:none}li{display:flex;align-items:center;gap:.35rem}canvas{display:block;width:100%;height:clamp(280px,54vh,680px);background:radial-gradient(ellipse at center,#1a2034,#080d18 70%);touch-action:none;cursor:grab}canvas:active{cursor:grabbing}canvas:focus-visible{outline:2px solid #8cd6de;outline-offset:-3px}i{width:.65rem;height:.65rem;border-radius:50%}button,select{background:#1e2939;color:inherit;border:1px solid #506076;border-radius:5px;padding:.4rem .6rem}select{max-width:min(100%,16rem)}`],
})
export class Galaxy implements AfterViewInit, OnDestroy {
  readonly graph = input.required<Graph>();
  readonly linksLoading = input(false);
  readonly typeColor = input.required<(type: string) => string>();
  readonly inspect = output<Page>();
  // Keep the interim render responsive while connection batches are arriving.
  readonly scene = computed(() => galaxyLayout(this.graph(), !this.linksLoading()));
  readonly colors = computed(() => new Map(
    [...new Set(this.graph().pages.map(page => page.type))].sort().map(type => [type, this.typeColor()(type)]),
  ));
  private readonly surface = viewChild.required<ElementRef<HTMLCanvasElement>>('surface');
  private observer?: ResizeObserver;
  private frame = 0;
  private yaw = 0; private tilt = .82; private zoom = 1;
  private projected: ReturnType<typeof projectGalaxy> = [];
  drag: { id: number; x: number; y: number; startX: number; startY: number; moved: boolean } | null = null;
  constructor() { effect(() => { this.scene(); this.colors(); this.schedule(); }); }
  ngAfterViewInit() { this.observer = new ResizeObserver(() => this.schedule()); this.observer.observe(this.surface().nativeElement); }
  ngOnDestroy() { this.observer?.disconnect(); cancelAnimationFrame(this.frame); }
  private schedule() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); }); }
  private draw() {
    const canvas = this.surface().nativeElement, ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(w*dpr) || canvas.height !== Math.round(h*dpr)) { canvas.width = Math.round(w*dpr); canvas.height = Math.round(h*dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const { nodes, edges } = this.scene();
    const points = projectGalaxy(nodes, this.yaw, this.tilt, this.zoom, w, h);
    ctx.strokeStyle = 'rgba(171,178,186,.22)'; ctx.lineWidth = .8; ctx.beginPath();
    for (const [i,j] of edges) { ctx.moveTo(points[i].x, points[i].y); ctx.lineTo(points[j].x, points[j].y); }
    ctx.stroke();
    this.projected = points.sort((a,b) => a.depth - b.depth);
    const colors = this.colors();
    for (const { x,y,r,index } of this.projected) {
      const base = colors.get(nodes[index].page.type)!;
      const light = ctx.createRadialGradient(x-r*.35,y-r*.4,0,x,y,r);
      light.addColorStop(0,'#eff6ff'); light.addColorStop(.38,base); light.addColorStop(1,'#202638');
      ctx.fillStyle = light; ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
    }
  }
  magnify(factor: number) { this.zoom = Math.min(6, Math.max(.5, this.zoom * factor)); this.schedule(); }
  reset() { this.yaw = 0; this.tilt = .82; this.zoom = 1; this.schedule(); }
  private orbit(dx: number, dy: number) { this.yaw += dx; this.tilt = Math.max(-1.5, Math.min(1.5,this.tilt + dy)); this.schedule(); }
  key(e: KeyboardEvent) {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault(); this.orbit(e.key === 'ArrowLeft' ? -.15 : e.key === 'ArrowRight' ? .15 : 0, e.key === 'ArrowUp' ? -.15 : e.key === 'ArrowDown' ? .15 : 0);
  }
  down(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0) return;
    this.surface().nativeElement.setPointerCapture(e.pointerId);
    this.drag = { id:e.pointerId, x:e.clientX, y:e.clientY, startX:e.clientX, startY:e.clientY, moved:false };
  }
  move(e: PointerEvent) {
    const d = this.drag; if (!d || d.id !== e.pointerId) return;
    if (Math.hypot(e.clientX-d.startX,e.clientY-d.startY)>4) d.moved = true;
    if (d.moved) this.orbit((e.clientX-d.x)*.009,(e.clientY-d.y)*.009);
    d.x=e.clientX; d.y=e.clientY;
  }
  up(e: PointerEvent) {
    const d = this.drag; if (!d || d.id !== e.pointerId) return;
    this.drag=null; if (d.moved) return;
    const box = this.surface().nativeElement.getBoundingClientRect();
    for (let i=this.projected.length-1;i>=0;i--) { const p=this.projected[i];
      if (Math.hypot(e.clientX-box.left-p.x,e.clientY-box.top-p.y)<=Math.max(p.r,4)) { const node=this.scene().nodes[p.index]; if(node) this.inspect.emit(node.page); break; }
    }
  }
  pick(el: HTMLSelectElement) { if (el.value !== '') this.inspect.emit(this.scene().nodes[Number(el.value)].page); el.value=''; }
}
