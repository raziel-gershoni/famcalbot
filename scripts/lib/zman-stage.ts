// What the zmanim screen's drawing (src/lib/zman-levels) needs of a page, over a smoke's fake DOM, so a smoke of the screen runs the
// real drawing and reads its rows, titles and buttons: a canvas that draws nothing, sizes, frames run by hand, and events that reach
// listeners put on an element itself (React's own come through the smoke's `mount`). `openStage` is given the smoke's fakes, because
// the home's render smoke has a fake DOM of its own beside scripts/lib/fake-dom.ts. How the drawing looks is not read here: that is
// the geometry and the labels smokes', and Chrome's.

import React from 'react';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
type FakeClass = { prototype: any };

export interface StageOptions {
  /** The fake DOM's element class, document and window. */
  FakeElement: FakeClass;
  document: Row;
  window: Row;
}

export interface Stage {
  /** The size of the screen the drawing gets. */
  size: { width: number; height: number };
  /** What the screen keeps clear at the top (Telegram's buttons), in px. */
  top: number;
  /** How many frames drew the sheet with its shade. */
  shades: number;
  /** Runs the animation frames there are, and the ones they ask for, up to `most` (60 a second), inside act. */
  frames: (most?: number) => Promise<void>;
  /** Calls every live ResizeObserver, after `size` changed. */
  resized: () => Promise<void>;
  /** An event on an element made by the drawing, with its way down and up again to the page's root; for React's listeners too. */
  fire: (target: any, type: string, extra?: Row) => Promise<Row>;
  /** A click as a keyboard makes it, or a finger's whole press at a point (the drawing answers the finger, not the click). */
  click: (target: any) => Promise<Row>;
  /** The live frames asked for and not run. */
  pending: () => number;
  /** Gives the fakes back as they were, for the smoke's other checks. */
  close: () => void;
}

const kebab = (key: string): string => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function openStage({ FakeElement, document, window }: StageOptions): Stage {
  const proto = FakeElement.prototype;
  const stage = { size: { width: 390, height: 844 }, top: 0, shades: 0 };
  const has = (el: any, cls: string): boolean => (el.className ?? '').split(' ').includes(cls);

  // ---- The element's own ----
  const undo: Array<() => void> = [];
  const own = (name: string, descriptor: PropertyDescriptor): void => {
    const was = Object.getOwnPropertyDescriptor(proto, name);
    undo.push(() => (was ? Object.defineProperty(proto, name, was) : delete proto[name]));
    Object.defineProperty(proto, name, { configurable: true, ...descriptor });
  };
  own('append', { value(this: any, ...nodes: any[]) { for (const n of nodes) this.appendChild(typeof n === 'string' ? document.createTextNode(n) : n); } });
  own('replaceChildren', { value(this: any, ...nodes: any[]) { this.textContent = ''; for (const n of nodes) this.appendChild(n); } });
  own('remove', { value(this: any) { this.parentNode?.removeChild(this); } });
  own('contains', { value(this: any, other: any) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; } });
  const one = (el: any, selector: string): boolean =>
    selector.split(',').some((s) => {
      const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[([\w-]+)\])?$/.exec(s.trim());
      if (!m) throw new Error(`zman-stage: unsupported selector ${s}`);
      return (!m[1] || el.localName === m[1]) && (!m[2] || has(el, m[2])) && (!m[3] || el.hasAttribute(m[3]));
    });
  own('closest', { value(this: any, selector: string): any { return one(this, selector) ? this : (this.parentNode?.nodeType === 1 ? this.parentNode.closest(selector) : null); } });
  own('dataset', {
    get(this: any) {
      return new Proxy({}, {
        get: (_t, key) => this.getAttribute(`data-${kebab(String(key))}`) ?? undefined,
        set: (_t, key, value) => (this.setAttribute(`data-${kebab(String(key))}`, value), true),
      });
    },
  });
  own('classList', {
    get(this: any) {
      const all = (): string[] => this.className.split(' ').filter(Boolean);
      return {
        contains: (cls: string) => all().includes(cls),
        toggle: (cls: string, on: boolean) => {
          const next = all().filter((c) => c !== cls);
          if (on) next.push(cls);
          this.className = next.join(' ');
        },
      };
    },
  });
  own('hidden', { get(this: any) { return this.hasAttribute('hidden'); }, set(this: any, on: boolean) { if (on) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); } });
  own('tabIndex', { get(this: any) { return Number(this.getAttribute('tabindex') ?? -1); }, set(this: any, v: number) { this.setAttribute('tabindex', v); } });
  own('dir', { get(this: any) { return this.getAttribute('dir') ?? ''; }, set(this: any, v: string) { this.setAttribute('dir', v); } });
  own('innerHTML', { get() { return ''; }, set() { /* the sun's own drawing: nothing here reads it */ } });
  own('getContext', { value: () => canvasContext(() => void stage.shades++) });
  own('setPointerCapture', { value: () => undefined });

  // ---- Sizes: the drawing's root is the screen; its insets; words are not measured to the pixel here ----
  const size = (name: 'clientWidth' | 'clientHeight', side: 'width' | 'height'): void => {
    const was = Object.getOwnPropertyDescriptor(proto, name);
    own(name, { get(this: any) { return has(this, 'zl') ? stage.size[side] : (was?.get?.call(this) ?? 0); }, set(this: any, v: number) { was?.set?.call(this, v); } });
  };
  size('clientWidth', 'width');
  size('clientHeight', 'height');
  /** What the screen put at the end of the title's line: a Close of 44 px, or what the smoke says it is. */
  const inCorner = (el: any, side: 'data-w' | 'data-h'): number => (el.childNodes.length ? Number(el.childNodes[0].getAttribute?.(side) ?? 44) : 0);
  own('offsetHeight', {
    get(this: any) {
      if (has(this, 'zl-inset-top')) return stage.top;
      if (has(this, 'zl-head-end')) return inCorner(this, 'data-h');
      return has(this, 'zl-foot') || has(this, 'zl-sentence') ? 20 : has(this, 'zl-head-note') && this.childNodes.length ? 90 : 0;
    },
  });
  own('offsetWidth', { get(this: any) { return has(this, 'zl-head-end') ? inCorner(this, 'data-w') : 0; } });

  // ---- Listeners that end with their signal ----
  const listen = proto.addEventListener ?? Object.getPrototypeOf(proto).addEventListener;
  own('addEventListener', {
    value(this: any, type: string, fn: (e: Row) => void, options?: any) {
      listen.call(this, type, fn, options);
      options?.signal?.addEventListener('abort', () => this.removeEventListener(type, fn));
    },
  });
  const wasDocument = { ...document };
  const wasWindow = { ...window };
  const listenDocument = document.addEventListener;
  document.addEventListener = (type: string, fn: () => void, options?: any) => {
    listenDocument(type, fn, options);
    options?.signal?.addEventListener('abort', () => document.removeEventListener(type, fn));
  };

  document.createRange = () => ({ selectNodeContents: () => undefined, getClientRects: () => [], getBoundingClientRect: () => ({ width: 120, height: 20, left: 0, right: 120, top: 0, bottom: 20 }) });

  // ---- The window ----
  const asked = new Map<number, (ts: number) => void>();
  let id = 1e6;
  let ts = 0;
  const others = window.requestAnimationFrame;
  const forget = window.cancelAnimationFrame;
  Object.assign(window, {
    HTMLButtonElement: class { static [Symbol.hasInstance](el: any) { return el?.localName === 'button'; } },
    devicePixelRatio: 1,
    // the drawing's frames only: whatever else the smoke's page asks for stays the smoke's
    requestAnimationFrame: (fn: (ts: number) => void) => (/\btick$/.test(fn.name) || !others ? (asked.set(++id, fn), id) : others(fn)),
    cancelAnimationFrame: (n: number) => (asked.delete(n) ? undefined : forget?.(n)),
    getComputedStyle: () => ({ fontFamily: 'Rubik', paddingTop: '0px' }),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (n: ReturnType<typeof setTimeout>) => clearTimeout(n),
  });
  window.matchMedia ??= (query: string) => ({ media: query, matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  const observers = new Set<any>();
  const Observer = window.ResizeObserver ?? class { observe() {} disconnect() {} };
  class StageObserver extends Observer {
    constructor(readonly told: (...a: any[]) => void) { super(told); observers.add(this); }
    disconnect() { observers.delete(this); super.disconnect(); }
  }
  window.ResizeObserver = StageObserver;
  (globalThis as Row).Element = FakeElement;

  const act = async (run: () => void): Promise<void> => {
    await React.act(async () => {
      run();
      for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
    });
  };
  const fire = async (target: any, type: string, extra: Row = {}): Promise<Row> => {
    const event: Row = {
      type, target, srcElement: target, bubbles: true, cancelable: true, isTrusted: true, defaultPrevented: false, timeStamp: Date.now(), button: 0, buttons: 0, detail: 1, clientX: 0, clientY: 0, pointerId: 1, isPrimary: true, ...extra,
      preventDefault() { event.defaultPrevented = true; },
      stopPropagation() { event.stopped = true; },
      stopImmediatePropagation() { event.stopped = true; },
    };
    const path: any[] = [];
    for (let n = target; n; n = n.parentNode) path.push(n);
    await act(() => {
      window.event = event;
      for (const capture of [true, false]) {
        for (const node of capture ? [...path].reverse() : path) {
          if (event.stopped) break;
          for (const l of [...node.listeners]) if (l.type === type && l.capture === capture) l.fn(event);
        }
      }
      window.event = undefined;
    });
    return event;
  };

  return Object.assign(stage, {
    frames: async (most = 240) => {
      for (let n = 0; n < most && asked.size > 0; ) {
        await act(() => {
          for (let i = 0; i < 30 && asked.size > 0 && n < most; i++, n++) {
            const now = [...asked.values()];
            asked.clear();
            ts += 16;
            for (const fn of now) fn(ts);
          }
        });
      }
    },
    resized: () => act(() => observers.forEach((o) => o.told([], o))),
    fire,
    click: (target: any) => fire(target, 'click', { detail: 0 }),
    pending: () => asked.size,
    close: () => {
      for (const back of undo.reverse()) back();
      document.addEventListener = wasDocument.addEventListener;
      delete document.createRange;
      for (const key of ['HTMLButtonElement', 'devicePixelRatio', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'setTimeout', 'clearTimeout', 'matchMedia', 'ResizeObserver']) {
        if (key in wasWindow) window[key] = wasWindow[key];
        else delete window[key];
      }
      delete (globalThis as Row).Element;
    },
  });
}

/** A 2d context that draws nothing: every word 7.6 px a letter. */
function canvasContext(onShade: () => void): any {
  const gradient = { addColorStop: () => undefined };
  return new Proxy({} as Row, {
    get: (t, key) => {
      if (key in t) return t[key as string];
      if (key === 'measureText') return (text: string) => ({ width: text.length * 7.6 });
      if (String(key).startsWith('create')) return () => gradient;
      return () => undefined;
    },
    set: (t, key, value) => {
      if (key === 'shadowColor') onShade();
      t[key as string] = value;
      return true;
    },
    has: () => true,
  });
}
