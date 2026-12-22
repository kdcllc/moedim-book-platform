// The "Crop from a family photo" tool: a modal dialog where a family draws a box around each person in one
// group photo and saves each crop as that person's next photo.
import { MAX_PHOTOS } from "../api-types";
import {
  type CropHandle,
  type CropRect,
  clampRect,
  cropStatus,
  defaultRect,
  dragHandle,
  fromDisplay,
  keyStep,
  rectFromDrag,
} from "../crop";
import { cropExample } from "../crop-example";
import { cropPhoto, type DecodedPhoto, PhotoPrepError } from "../image-prep";
import { button, errorBox, h, nextId, type StepContext } from "../ui";

const PREVIEW_SIDE = 160;
const DISPLAY_MAX_SIDE = 1200;
const BOX_LABEL = "Crop box, use arrow keys to move, Shift for bigger steps; press R to switch to resize";

const HANDLES: CropHandle[] = ["nw", "ne", "sw", "se"];

/** Opens the crop tool for `dec` (released when the dialog closes). `onChange` runs after every saved photo. */
export function openCropDialog(
  ctx: StepContext,
  dec: DecodedPhoto,
  opts: { onChange(): void; onClosed(): void },
): void {
  const W = dec.width;
  const H = dec.height;
  let rect: CropRect = defaultRect(W, H);
  let mode: "move" | "resize" = "move";
  let saving = false;
  let closed = false;
  const openSignal = ctx.signal;
  let frame = 0;
  let personId = "";

  const people = () => ctx.order?.family.people ?? [];
  const count = (id: string) => ctx.order?.photos[id]?.length ?? 0;

  // ---- display canvas + box overlay
  const shown = document.createElement("canvas");
  const k = Math.min(1, DISPLAY_MAX_SIDE / Math.max(W, H));
  shown.width = Math.max(1, Math.round(W * k));
  shown.height = Math.max(1, Math.round(H * k));
  shown.className = "crop-image";
  shown.getContext("2d")?.drawImage(dec.source, 0, 0, shown.width, shown.height);
  shown.setAttribute("aria-hidden", "true");

  const handleEls = HANDLES.map((hd) =>
    h("span", { class: `crop-handle crop-handle-${hd}`, "data-handle": hd, "aria-hidden": "true" }, h("span", {})),
  );
  const boxEl = h("div", { class: "crop-box", tabindex: "0", role: "group", "aria-label": BOX_LABEL }, handleEls);
  const stage = h("div", { class: "crop-stage" }, [shown, boxEl]);

  // ---- preview, status
  const preview = document.createElement("canvas");
  preview.className = "crop-preview";
  preview.setAttribute("aria-hidden", "true");
  const sizeText = h("p", { class: "crop-size" });
  const warn = h("p", { class: "crop-warn", role: "status", "aria-live": "polite" });
  const MODE_MOVE = "Mode: move the box. Press R to resize.";
  const MODE_RESIZE = "Mode: resize the box (top-left stays). Press R to move.";
  const modeText = h("p", { class: "hint crop-mode", role: "status", "aria-live": "polite" }, MODE_MOVE);
  const say = h("p", { class: "crop-saved", role: "status", "aria-live": "polite" });
  const errHolder = h("div", {});

  // ---- person picker
  const selectId = nextId("crop-person");
  const select = h("select", { id: selectId });
  const saveBtn = button("Save", () => void save(), { primary: true });

  function fillPicker(prefer?: string): void {
    const list = people();
    select.replaceChildren(
      ...list.map((p) => {
        const o = h("option", { value: p.id }, `${p.name} — ${count(p.id)} of ${MAX_PHOTOS}`);
        o.disabled = count(p.id) >= MAX_PHOTOS;
        return o;
      }),
    );
    const free = list.filter((p) => count(p.id) < MAX_PHOTOS);
    const pick = free.find((p) => p.id === prefer) ?? free[0] ?? list.find((p) => p.id === prefer) ?? list[0];
    if (pick) {
      select.value = pick.id;
      personId = pick.id;
    }
    refreshSave();
  }

  /** After a save: the next person after the current one who still has room (wrapping round). */
  function nextWithRoom(from: string): string | undefined {
    const list = people();
    const i = list.findIndex((p) => p.id === from);
    for (let step = 1; step <= list.length; step += 1) {
      const p = list[(i + step) % list.length];
      if (p && count(p.id) < MAX_PHOTOS) return p.id;
    }
    return undefined;
  }

  function refreshSave(): void {
    const p = people().find((x) => x.id === personId);
    saveBtn.textContent = p ? `Save for ${p.name}` : "Save";
    const full = !p || count(p.id) >= MAX_PHOTOS;
    saveBtn.disabled = saving || full || !cropStatus(rect).canSave;
  }

  // ---- rendering the box
  function paintBox(): void {
    boxEl.style.left = `${(rect.x / W) * 100}%`;
    boxEl.style.top = `${(rect.y / H) * 100}%`;
    boxEl.style.width = `${(rect.width / W) * 100}%`;
    boxEl.style.height = `${(rect.height / H) * 100}%`;
    if (!frame) frame = requestAnimationFrame(paintPreview);
    refreshSave();
  }

  let lastWarn: string | null | undefined;
  function paintPreview(): void {
    frame = 0;
    const s = Math.min(1, PREVIEW_SIDE / Math.max(rect.width, rect.height));
    const pw = Math.max(1, Math.round(rect.width * s));
    const ph = Math.max(1, Math.round(rect.height * s));
    if (preview.width !== pw) preview.width = pw;
    if (preview.height !== ph) preview.height = ph;
    const c = preview.getContext("2d");
    if (c) {
      c.clearRect(0, 0, pw, ph);
      c.drawImage(dec.source, rect.x, rect.y, rect.width, rect.height, 0, 0, pw, ph);
    }
    sizeText.textContent = `${rect.width} × ${rect.height} pixels`;
    const st = cropStatus(rect);
    if (st.warning !== lastWarn) {
      lastWarn = st.warning;
      warn.textContent = st.warning ?? "";
      warn.classList.toggle("crop-warn-error", !st.canSave);
    }
  }

  function setRect(r: CropRect): void {
    rect = clampRect(r, W, H);
    paintBox();
  }

  // ---- pointer: draw, move, resize
  let drag: {
    id: number;
    kind: CropHandle | "draw";
    startX: number;
    startY: number;
    start: CropRect;
    moved: boolean;
  } | null = null;

  const local = (ev: PointerEvent) => {
    const r = shown.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top, scale: r.width / W || 1 };
  };

  stage.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 && ev.pointerType === "mouse") return;
    const t = ev.target as HTMLElement;
    const handle = t.closest<HTMLElement>("[data-handle]")?.dataset.handle as CropHandle | undefined;
    const inBox = !!t.closest(".crop-box");
    const p = local(ev);
    const kind: CropHandle | "draw" = handle ?? (inBox ? "move" : "draw");
    drag = { id: ev.pointerId, kind, startX: p.x, startY: p.y, start: rect, moved: kind !== "draw" };
    try {
      stage.setPointerCapture(ev.pointerId);
    } catch {
      /* not capturable (e.g. synthetic) */
    }
    ev.preventDefault();
    boxEl.focus({ preventScroll: true });
  });

  stage.addEventListener("pointermove", (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const p = local(ev);
    if (drag.kind === "draw") {
      // A tap, or a drag under 6 display px, keeps the current box.
      if (!drag.moved) {
        if (Math.hypot(p.x - drag.startX, p.y - drag.startY) < 6) return;
        drag.moved = true;
        say.textContent = "";
      }
      const a = fromDisplay({ x: drag.startX, y: drag.startY, width: 1, height: 1 }, p.scale);
      const b = fromDisplay({ x: p.x, y: p.y, width: 1, height: 1 }, p.scale);
      setRect(rectFromDrag({ x: a.x, y: a.y }, { x: b.x, y: b.y }, W, H));
    } else {
      const d = fromDisplay({ x: p.x - drag.startX, y: p.y - drag.startY, width: 1, height: 1 }, p.scale);
      setRect(dragHandle(drag.start, drag.kind, d.x, d.y, W, H));
    }
  });

  const endDrag = (ev: PointerEvent) => {
    if (drag && ev.pointerId === drag.id) drag = null;
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);

  // ---- keyboard
  boxEl.addEventListener("keydown", (ev) => {
    if ((ev.key === "r" || ev.key === "R") && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      mode = mode === "move" ? "resize" : "move";
      modeText.textContent = mode === "move" ? MODE_MOVE : MODE_RESIZE;
      ev.preventDefault();
      return;
    }
    const next = keyStep(rect, ev.key, ev.shiftKey, W, H, mode);
    if (!next) return;
    ev.preventDefault();
    setRect(next);
  });

  function announce(msg: string): void {
    // The one announcement path while the dialog is open: this visible polite status line (the page behind a
    // modal is inert, so ctx.announce would not be heard).
    say.textContent = "";
    queueMicrotask(() => {
      say.textContent = msg;
    });
  }

  select.addEventListener("change", () => {
    personId = select.value;
    refreshSave();
  });

  // ---- save
  /** The dialog was closed, or the step it was opened from was left: a save in flight stops quietly. */
  const gone = () => closed || openSignal.aborted;

  async function save(): Promise<void> {
    const cur = ctx.order;
    const p = people().find((x) => x.id === personId);
    if (!cur || !p || saving) return;
    const used = new Set((cur.photos[p.id] ?? []).map((x) => x.n));
    const n = ([1, 2, 3] as const).find((i) => !used.has(i));
    errHolder.replaceChildren();
    if (!n) {
      errHolder.replaceChildren(errorBox(new Error(`${p.name} already has ${MAX_PHOTOS} photos. Remove one first.`)));
      return;
    }
    saving = true;
    refreshSave();
    try {
      const blob = await cropPhoto(dec.source, rect);
      if (gone()) return;
      const updated = await ctx.api.putPhoto(cur.orderId, p.id, n, blob);
      if (openSignal.aborted) return;
      ctx.setOrder(updated);
      opts.onChange();
      if (closed) {
        ctx.announce(`Photo added for ${p.name}.`);
        return;
      }
      const nextPid = nextWithRoom(p.id);
      const nextName = people().find((x) => x.id === nextPid)?.name;
      announce(
        nextName && nextPid !== p.id
          ? `Photo added for ${p.name}. Now draw a box around ${nextName}.`
          : `Photo added for ${p.name}.`,
      );
      fillPicker(nextPid);
    } catch (e) {
      if (gone()) return;
      errHolder.replaceChildren(
        errorBox(e instanceof PhotoPrepError || e instanceof Error ? e : new Error("The photo could not be saved.")),
      );
    } finally {
      if (!gone()) {
        saving = false;
        refreshSave();
      }
    }
  }

  // ---- the dialog
  const titleId = nextId("crop-title");
  const title = h("h2", { id: titleId, tabindex: "-1" }, "Crop a photo for each person");
  const done = button("Done", () => dialog.close());
  const dialog = h("dialog", { class: "crop-dialog", "aria-labelledby": titleId }, [
    title,
    h(
      "ol",
      { class: "crop-steps" },
      [
        "Pick the person.",
        "Drag a box around their head and shoulders (or move and resize the box with the corner handles).",
        "Check the preview.",
        'Press "Save for" and the person\'s name.',
        "Pick the next person and repeat.",
        "Press Done when everyone has a photo.",
      ].map((t) => h("li", {}, t)),
    ),
    h("h3", {}, "A good crop"),
    h(
      "ul",
      { class: "crop-rules" },
      [
        "Include the whole head and the shoulders.",
        "One person per box.",
        "Do not cut off the face, chin or hair.",
        "No other face in the box.",
        "The bigger the box the better.",
        "A clear, sharp, well-lit face works best.",
      ].map((t) => h("li", {}, t)),
    ),
    cropExample(),
    h("div", { class: "field crop-person" }, [h("label", { for: selectId }, "Person"), select]),
    h("div", { class: "crop-stage-wrap" }, stage),
    modeText,
    h("div", { class: "crop-side" }, [
      h("div", { class: "crop-preview-box" }, [h("p", { class: "strong" }, "Preview"), preview]),
      h("div", {}, [sizeText, warn]),
    ]),
    errHolder,
    say,
    h("div", { class: "actions" }, [saveBtn, done]),
  ]);

  dialog.addEventListener("close", () => {
    closed = true;
    if (frame) cancelAnimationFrame(frame);
    dec.close();
    dialog.remove();
    opts.onClosed();
  });

  document.body.append(dialog);
  ctx.signal.addEventListener(
    "abort",
    () => {
      if (dialog.open) dialog.close();
    },
    { once: true },
  );
  fillPicker();
  paintBox();
  paintPreview();
  dialog.showModal();
  title.focus();
}
