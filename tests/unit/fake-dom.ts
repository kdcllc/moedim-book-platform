// A very small DOM for unit tests in the node environment: just what src/dom.ts, src/create/ui.ts, the theme toggle,
// the step list and the book panel use.

export class FakeNode {
  parentElement: FakeElement | null = null;
  childNodes: FakeNode[] = [];
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value) this.append(new FakeText(value));
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      const node = typeof n === "string" ? new FakeText(n) : n;
      node.parentElement = this instanceof FakeElement ? this : null;
      this.childNodes.push(node);
    }
  }
  replaceChildren(...nodes: (FakeNode | string)[]): void {
    this.childNodes = [];
    this.append(...nodes);
  }
}

export class FakeText extends FakeNode {
  constructor(private readonly text: string) {
    super();
  }
  override get textContent(): string {
    return this.text;
  }
}

export class FakeElement extends FakeNode {
  className = "";
  hidden = false;
  open = false;
  disabled = false;
  checked = false;
  tabIndex = 0;
  type = "";
  name = "";
  value = "";
  offsetLeft = 0;
  offsetWidth = 0;
  clientWidth = 0;
  scrollLeft = 0;
  attrs = new Map<string, string>();
  private listeners = new Map<string, ((ev: unknown) => void)[]>();
  constructor(readonly tag: string) {
    super();
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k === "type") this.type = String(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string, ev: unknown = { preventDefault() {} }): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
  /** Every element below this one, in document order. */
  all(): FakeElement[] {
    return this.childNodes.flatMap((c) => (c instanceof FakeElement ? [c, ...c.all()] : []));
  }
  byTag(tag: string): FakeElement[] {
    return this.all().filter((e) => e.tag === tag);
  }
  byClass(cls: string): FakeElement[] {
    return this.all().filter((e) => e.className.split(" ").includes(cls));
  }
  /** Only ".class" and "[attr=value]". */
  querySelector(selector: string): FakeElement | null {
    const attr = /^\[([a-z-]+)=([a-z]+)\]$/.exec(selector);
    const hit = attr
      ? this.all().find((e) => e.getAttribute(attr[1] ?? "") === attr[2])
      : this.byClass(selector.slice(1))[0];
    return hit ?? null;
  }
}

/** The value, or a failed test when it is missing. */
export function must<T>(v: T | null | undefined): T {
  if (v === null || v === undefined) throw new Error("expected a value");
  return v;
}

export const fakeDocument = () => ({
  createElement: (tag: string) => new FakeElement(tag),
  createTextNode: (text: string) => new FakeText(text),
  documentElement: new FakeElement("html"),
});
