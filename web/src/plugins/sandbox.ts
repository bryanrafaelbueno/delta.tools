import type { PluginManifest, ConvertResult, ConvertInput } from '../types';

interface SandboxMessage {
  kind: string;
  reqId?: number;
  payload?: unknown;
}

// The sandbox document lives at /sandbox.html (web/public/sandbox.html). It
// has its own CSP (allowing eval for plugin code and network limited to the
// app origin's /api/proxy), so the main app shell can keep a strict CSP
// without 'unsafe-inline' or 'unsafe-eval'. The iframe is sandboxed to an
// opaque origin, so it can never touch the parent DOM, cookies or storage.
const SANDBOX_URL = '/sandbox.html';
const CONVERT_TIMEOUT_MS = 120_000;

export class Sandbox {
  private iframe: HTMLIFrameElement;
  private port: MessagePort;
  private port2: MessagePort | null;
  private ready: Promise<void>;
  private rejectReady: (e: Error) => void;
  private pending = new Map<number, { resolve: (v: ConvertResult) => void; reject: (e: Error) => void; timer: number }>();
  private nextId = 1;
  private initialized = false;
  private dead = false;
  private destroyed = false;

  constructor(manifest: PluginManifest) {
    this.iframe = document.createElement('iframe');
    this.iframe.style.display = 'none';
    this.iframe.setAttribute('sandbox', 'allow-scripts');
    this.iframe.setAttribute('aria-hidden', 'true');
    this.iframe.tabIndex = -1;

    const channel = new MessageChannel();
    this.port = channel.port1;
    this.port2 = channel.port2;

    let resolveReady: () => void = () => {};
    this.rejectReady = () => {};
    this.ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      this.rejectReady = reject;
    });
    // Avoid unhandled rejection noise if a caller never awaits init().
    this.ready.catch(() => undefined);

    this.port.onmessage = (event: MessageEvent<SandboxMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.kind === 'ready') {
        resolveReady();
        return;
      }
      if (msg.kind === 'error') {
        const err = new Error(String(msg.payload ?? 'Plugin error'));
        if (msg.reqId != null) {
          this.settle(msg.reqId, null, err);
        } else {
          this.rejectReady(err);
        }
        return;
      }
      if (msg.kind === 'result' && msg.reqId != null) {
        this.settle(msg.reqId, msg.payload as ConvertResult, null);
      }
    };
    if (typeof this.port.start === 'function') this.port.start();

    // Only the very first load gets the MessagePort + plugin code. If the
    // iframe ever loads another document (e.g. plugin navigates itself away),
    // the port is gone and we fail all pending/future work — file buffers are
    // never posted to a foreign document.
    this.iframe.addEventListener('load', () => {
      if (this.destroyed) return;
      if (this.initialized) {
        this.dead = true;
        this.failAll(new Error('Sandbox navigated unexpectedly'));
        return;
      }
      this.initialized = true;
      const contentWindow = this.iframe.contentWindow;
      const port2 = this.port2;
      this.port2 = null;
      if (!contentWindow || !port2) {
        this.dead = true;
        this.rejectReady(new Error('Sandbox failed to initialize'));
        return;
      }
      contentWindow.postMessage({ kind: 'init', payload: { code: manifest.entry } }, '*', [port2]);
    });

    this.iframe.src = SANDBOX_URL;
    document.body.appendChild(this.iframe);
  }

  private settle(reqId: number, value: ConvertResult | null, error: Error | null): void {
    const p = this.pending.get(reqId);
    if (!p) return;
    this.pending.delete(reqId);
    clearTimeout(p.timer);
    if (error) p.reject(error);
    else p.resolve(value as ConvertResult);
  }

  private failAll(error: Error): void {
    for (const [reqId] of [...this.pending]) this.settle(reqId, null, error);
  }

  async init(): Promise<void> {
    await this.ready;
  }

  async convert(input: ConvertInput): Promise<ConvertResult> {
    await this.ready;
    if (this.dead || this.destroyed) throw new Error('Sandbox is no longer available');
    return new Promise((resolve, reject) => {
      const reqId = this.nextId++;
      const timer = window.setTimeout(() => {
        this.settle(reqId, null, new Error('Plugin timed out'));
      }, CONVERT_TIMEOUT_MS);
      this.pending.set(reqId, { resolve, reject, timer });
      // Strip function-ish payloads; send plain data (structured clone safe).
      this.port.postMessage({
        kind: 'convert',
        reqId,
        payload: {
          input: {
            name: input.name,
            type: input.type,
            ext: input.ext,
            data: input.data,
          },
        },
      });
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.dead = true;
    this.failAll(new Error('Sandbox destroyed'));
    try {
      this.port.close();
    } catch {
      // ignore
    }
    this.iframe.remove();
  }
}
