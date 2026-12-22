import { MAX_PHOTOS, type OrderView, type PersonInput } from "../api-types";
import { CROP_DECODE_MAX_SIDE, decodePhoto, PhotoPrepError, preparePhoto } from "../image-prep";
import { backButton, button, errorBox, field, h, nextId, picture, type StepContext, type StepModule } from "../ui";
import { openCropDialog } from "./crop-dialog";

export const step: StepModule = {
  title: "Photos",
  render(ctx: StepContext) {
    const stepSignal = ctx.signal;
    const root = h("section", {}, [
      h("h1", { tabindex: "-1" }, "Photos"),
      h(
        "p",
        {},
        `Add 1 to ${MAX_PHOTOS} photos of each person. Tips: face clearly visible, good light, no sunglasses. Photos are made smaller in your browser, and location data is removed, before they are saved.`,
      ),
    ]);
    const list = h("div", { class: "people" });
    const notes = new Map<string, string>();
    const errHolder = h("div", {});
    const check = button(
      "Check my photos",
      async () => {
        const o = ctx.order;
        if (!o) return;
        errHolder.replaceChildren();
        const missing = o.family.people.filter((p) => !o.photos[p.id]?.length);
        if (missing.length) {
          errHolder.replaceChildren(
            errorBox(new Error(`Add at least one photo for ${missing.map((p) => p.name).join(", ")}.`)),
          );
          return;
        }
        check.disabled = true;
        try {
          await ctx.api.startRun(o.orderId, { until: "descriptions" });
          await ctx.go("describe");
        } catch (e) {
          errHolder.replaceChildren(errorBox(e));
          check.disabled = false;
        }
      },
      { primary: true },
    );
    const back = backButton(() => void ctx.go("family"));

    function personCard(p: PersonInput, o: OrderView): HTMLElement {
      const photos = o.photos[p.id] ?? [];
      const input = h("input", {
        type: "file",
        accept: "image/*",
        multiple: true,
        "data-person": p.id,
        class: "sr-only",
      });
      input.disabled = photos.length >= MAX_PHOTOS;
      const f = field(`Add photos of ${p.name}`, input, `${photos.length} of ${MAX_PHOTOS} added`);
      const choose = h("label", { for: input.id, class: input.disabled ? "btn disabled" : "btn" }, "Choose photos");
      input.after(choose);
      const note = notes.get(p.id);
      if (note) f.setError(note);
      input.addEventListener("change", async () => {
        const files = Array.from(input.files ?? []);
        input.value = "";
        notes.delete(p.id);
        for (const file of files) {
          const cur = ctx.order;
          if (!cur) return;
          const used = new Set((cur.photos[p.id] ?? []).map((x) => x.n));
          const n = ([1, 2, 3] as const).find((k) => !used.has(k));
          if (!n) {
            fail(`${p.name} already has ${MAX_PHOTOS} photos. Remove one first.`);
            break;
          }
          try {
            const blob = await preparePhoto(file);
            ctx.setOrder(await ctx.api.putPhoto(cur.orderId, p.id, n, blob));
            ctx.announce(`Photo added for ${p.name}.`);
          } catch (e) {
            if (e instanceof PhotoPrepError) fail(e.message);
            else fail(e instanceof Error ? e.message : "The photo could not be saved.");
            break;
          }
        }
        draw();
        const again = list.querySelector<HTMLInputElement>(`input[data-person="${p.id}"]`);
        (again && !again.disabled ? again : check).focus();
      });
      function fail(text: string) {
        notes.set(p.id, text);
      }

      const thumbs = !photos.length
        ? null
        : h(
            "ul",
            { class: "thumbs" },
            photos.map((ph) => {
              const rm = button(
                "Remove",
                async () => {
                  const cur = ctx.order;
                  if (!cur) return;
                  rm.disabled = true;
                  try {
                    ctx.setOrder(await ctx.api.deletePhoto(cur.orderId, p.id, ph.n));
                    ctx.announce(`Photo removed for ${p.name}.`);
                  } catch (e) {
                    errHolder.replaceChildren(errorBox(e));
                  }
                  draw();
                  list.querySelector<HTMLInputElement>(`input[data-person="${p.id}"]`)?.focus();
                },
                { ariaLabel: `Remove photo ${ph.n} of ${p.name}` },
              );
              return h("li", {}, [picture(ph.url, `Photo ${ph.n} of ${p.name}`), rm]);
            }),
          );
      const id = nextId("who");
      return h("fieldset", { class: "person", "aria-labelledby": id }, [h("legend", { id }, p.name), thumbs, f.root]);
    }

    function draw() {
      const o = ctx.order;
      if (!o) {
        list.replaceChildren(h("p", {}, "Go back to the first step to start."));
        return;
      }
      list.replaceChildren(...o.family.people.map((p) => personCard(p, o)));
      syncGroup();
    }

    // "Have a family photo?": one group photo, a box per person (the tool is in crop-dialog.ts)
    const groupInput = h("input", {
      type: "file",
      accept: "image/*",
      class: "sr-only",
      "aria-label": "Choose a family photo",
    });
    const groupLabel = h(
      "label",
      { for: groupInput.id || (groupInput.id = nextId("family-photo")), class: "btn" },
      "Crop from a family photo",
    );
    const groupHint = h("p", { class: "hint", id: nextId("family-photo-hint") });
    groupInput.setAttribute("aria-describedby", groupHint.id);
    const groupErr = h("div", {});
    const entryHeadId = nextId("crop-entry-h");
    const groupSection = h("section", { class: "crop-entry", "aria-labelledby": entryHeadId }, [
      h("h2", { id: entryHeadId }, "Have a family photo?"),
      h("p", {}, "Cut out each person from one group photo."),
      groupInput,
      groupLabel,
      groupHint,
      groupErr,
    ]);
    function syncGroup() {
      const o = ctx.order;
      const full = !o || o.family.people.every((p) => (o.photos[p.id]?.length ?? 0) >= MAX_PHOTOS);
      groupInput.disabled = full;
      groupLabel.classList.toggle("disabled", full);
      groupHint.textContent = !o
        ? "Go back to the first step to start."
        : full
          ? `Everyone already has ${MAX_PHOTOS} photos. Remove one first.`
          : "";
    }
    groupInput.addEventListener("change", async () => {
      const file = groupInput.files?.[0];
      groupInput.value = "";
      groupErr.replaceChildren();
      if (!file || !ctx.order) return;
      try {
        if (file.type && !file.type.startsWith("image/"))
          throw new PhotoPrepError("That file is not a picture. Choose a JPEG or PNG photo.");
        const dec = await decodePhoto(file, CROP_DECODE_MAX_SIDE);
        openCropDialog(ctx, dec, {
          onChange: () => draw(),
          onClosed: () => {
            if (stepSignal.aborted) return;
            draw();
            queueMicrotask(() => (groupInput.disabled ? check : groupInput).focus());
          },
        });
      } catch (e) {
        groupErr.replaceChildren(errorBox(e));
      }
    });

    draw();
    syncGroup();
    root.append(groupSection, list, errHolder, h("div", { class: "actions" }, [back, check]));
    return root;
  },
};
