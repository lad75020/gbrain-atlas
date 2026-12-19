import { Injectable } from '@angular/core';
import { Observable, Subscriber, timeout } from 'rxjs';

export class AtlasError extends Error {
  constructor(readonly status: number, readonly error: { error?: string } | null) {
    super(error?.error ?? 'Atlas connection unavailable.');
  }
}

interface StreamEvent {
  event: string;
  data: any;
}
interface Frame extends StreamEvent {
  type: string;
  id: string;
  status: number;
}
interface Request {
  id: string;
  encoded: string;
  subscriber: Subscriber<Frame>;
  subscription: boolean;
  sent: boolean;
}

@Injectable({ providedIn: 'root' })
export class AtlasSocket {
  private socket?: WebSocket;
  private requests = new Map<string, Request>();
  private sequence = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private connectDeadline?: ReturnType<typeof setTimeout>;
  private retryDelay = 250;
  private retryCount = 0;

  call<T>(op: string, query?: Record<string, string>, body?: object, ms = 45_000): Observable<T> {
    return new Observable<T>(subscriber => this.request({ type: 'call', op, query, body }).subscribe({
      next: frame => {
        if (frame.type === 'result') {
          subscriber.next(frame.data);
          subscriber.complete();
        }
      },
      error: error => subscriber.error(error),
    })).pipe(timeout(ms));
  }

  stream(op: string, query: Record<string, string>): Observable<StreamEvent> {
    const request = this.request({ type: 'call', op, query });
    if (op !== 'graph.stream' && op !== 'graph.links') return request.pipe(timeout({ each: 90_000 }));

    return new Observable<StreamEvent>(subscriber => {
      let timer: ReturnType<typeof setTimeout>;
      const reset = () => {
        clearTimeout(timer);
        timer = setTimeout(() => subscriber.error(new AtlasError(408, {
          error: 'No pages or links were received for 30 seconds.',
        })), 30_000);
      };
      reset();
      subscriber.add(() => clearTimeout(timer));
      return request.subscribe({
        next: frame => {
          // Phase markers and empty batches do not represent received graph data.
          const rows = frame.event === 'pages' ? frame.data?.pages : frame.event === 'batch' ? frame.data?.links : undefined;
          if (frame.type === 'event' && Array.isArray(rows) && rows.length) reset();
          subscriber.next(frame);
        },
        error: error => subscriber.error(error),
        complete: () => subscriber.complete(),
      });
    });
  }

  subscribe<T>(topic: string, fallback: T, query?: Record<string, string>): Observable<T> {
    return new Observable(subscriber => this.request({ type: 'subscribe', topic, query }, true).subscribe({
      next: frame => subscriber.next(frame.status === 200 ? frame.data : fallback),
      error: () => subscriber.next(fallback),
    }));
  }

  private request(message: object, subscription = false): Observable<Frame> {
    return new Observable(subscriber => {
      if (this.requests.size >= 32) {
        subscriber.error(new AtlasError(429, { error: 'Too many requests in progress' }));
        return;
      }
      const id = String(++this.sequence);
      const request = { id, encoded: JSON.stringify({ ...message, id }), subscriber, subscription, sent: false };
      this.requests.set(id, request);
      this.connect();
      this.send(request);
      return () => {
        if (!this.requests.delete(id)) return;
        if (request.sent && this.socket?.readyState === WebSocket.OPEN) {
          this.socket.send(JSON.stringify({ type: 'cancel', id }));
        }
        if (!this.requests.size) {
          clearTimeout(this.retry);
          this.retry = undefined;
        }
      };
    });
  }

  private send(request: Request) {
    if (request.sent || this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount + new Blob([request.encoded]).size > 2 * 1024 * 1024) {
      this.requests.delete(request.id);
      request.subscriber.error(new AtlasError(429, { error: 'Atlas connection is busy.' }));
      return;
    }
    request.sent = true;
    this.socket.send(request.encoded);
  }

  private connect() {
    if (this.socket || this.retry || !this.requests.size) return;
    const url = new URL('/api/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = this.socket = new WebSocket(url);
    const disconnect = () => {
      if (socket !== this.socket) return;
      this.socket = undefined;
      clearTimeout(this.connectDeadline);
      clearInterval(this.heartbeat);
      socket.close();
      const interrupted = [...this.requests];
      if (interrupted.some(([, request]) => request.subscription) && this.retryCount < 8) {
        this.retryCount++;
        this.retry = setTimeout(() => {
          this.retry = undefined;
          this.connect();
        }, Math.min(8000, this.retryDelay * (0.5 + Math.random())));
        this.retryDelay = Math.min(8000, this.retryDelay * 2);
      }
      for (const [id, request] of interrupted) {
        if (request.subscription) {
          request.sent = false;
          request.subscriber.next({ type: 'snapshot', id, event: '', status: 0, data: null });
        } else {
          this.requests.delete(id);
          request.subscriber.error(new AtlasError(0, null));
        }
      }
    };
    this.connectDeadline = setTimeout(disconnect, 10_000);
    let lastPong = Date.now();
    socket.onopen = () => {
      if (socket !== this.socket) return;
      clearTimeout(this.connectDeadline);
      for (const request of this.requests.values()) this.send(request);
      lastPong = Date.now();
      socket.send('{"type":"ping"}');
      this.heartbeat = setInterval(() => {
        if (Date.now() - lastPong > 30_000) disconnect();
        else socket.send('{"type":"ping"}');
      }, 10_000);
    };
    socket.onmessage = event => {
      if (socket !== this.socket) return;
      let frame: Frame;
      try { frame = JSON.parse(event.data); }
      catch { disconnect(); return; }
      if (frame.type === 'pong') {
        lastPong = Date.now();
        this.retryDelay = 250;
        this.retryCount = 0;
        return;
      }
      const request = this.requests.get(frame.id);
      if (!request) return;
      if (frame.type === 'result') {
        this.requests.delete(frame.id);
        if (frame.status >= 400) request.subscriber.error(new AtlasError(frame.status, frame.data));
        else {
          request.subscriber.next(frame);
          request.subscriber.complete();
        }
      } else {
        request.subscriber.next(frame);
      }
    };
    socket.onclose = disconnect;
    socket.onerror = disconnect;
  }
}
