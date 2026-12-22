import { AGE_GROUPS, type AgeGroup, MAX_PEOPLE, PERSON_ID, type PersonInput, ROLES, type Role } from "../api-types";
import { ROLE_LABELS } from "../labels";
import { backButton, button, errorBox, field, focusFirstInvalid, h, nextId, type StepModule } from "../ui";

export { ROLE_LABELS };

const AGE_LABELS: Record<AgeGroup, string> = {
  "child-2-5": "Child, 2 to 5",
  "child-6-9": "Child, 6 to 9",
  "child-10-13": "Child, 10 to 13",
  teen: "Teen, 14 to 17",
  adult: "Adult",
  "older-adult": "Older adult",
};
const YOUNG: readonly AgeGroup[] = ["child-2-5", "child-6-9", "child-10-13", "teen"];
const NAME_MAX = 40;

/** Name to id: lowercase, runs outside a-z0-9 become "-", leading digits/dashes dropped, 20 chars, "person" if empty. */
export function deriveId(name: string, taken: ReadonlySet<string>): string {
  let base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 20)
    .replace(/-+$/, "");
  if (!base) base = "person";
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  if (!PERSON_ID.test(id)) throw new Error(`Cannot make an id from "${name}"`);
  return id;
}

interface Draft {
  key: string;
  id: string | null;
  name: string;
  role: Role;
  ageGroup: AgeGroup;
  described: boolean;
  modeTouched: boolean;
}

export const step: StepModule = {
  title: "Your family",
  render(ctx) {
    const drafts: Draft[] = (ctx.order?.family.people ?? []).map((p) => ({
      key: nextId("p"),
      id: p.id,
      name: p.name,
      role: p.role,
      ageGroup: p.ageGroup,
      described: p.mode === "described",
      modeTouched: true,
    }));
    const blank = (): Draft => ({
      key: nextId("p"),
      id: null,
      name: "",
      role: "ima",
      ageGroup: "adult",
      described: false,
      modeTouched: false,
    });
    if (!drafts.length) drafts.push(blank());

    const root = h("section", {}, [
      h("h1", { tabindex: "-1" }, "Your family"),
      h("p", {}, `Add the people who will appear in the book, from 1 to ${MAX_PEOPLE}. First names only.`),
    ]);
    const list = h("div", { class: "people" });
    const errHolder = h("div", {});
    const addBtn = button("Add a person", () => {
      sync();
      drafts.push(blank());
      draw();
      focusLast();
    });
    const nameErrors = new Map<string, (m: string | null) => void>();

    function sync() {
      /* drafts are updated live by input handlers */
    }
    function focusLast() {
      const inputs = list.querySelectorAll<HTMLInputElement>("input[type=text]");
      inputs[inputs.length - 1]?.focus();
    }

    function draw() {
      nameErrors.clear();
      list.replaceChildren(...drafts.map((d, i) => card(d, i)));
      addBtn.disabled = drafts.length >= MAX_PEOPLE;
    }

    function card(d: Draft, i: number): HTMLElement {
      const name = h("input", { type: "text", maxlength: NAME_MAX, autocomplete: "off", value: d.name });
      name.addEventListener("input", () => {
        d.name = name.value;
        nf.setError(null);
      });
      const nf = field("First name", name);
      nameErrors.set(d.key, nf.setError);

      const role = h(
        "select",
        {},
        ROLES.map((r) => h("option", { value: r }, ROLE_LABELS[r])),
      );
      role.value = d.role;
      role.addEventListener("change", () => {
        d.role = role.value as Role;
      });

      const age = h(
        "select",
        {},
        AGE_GROUPS.map((a) => h("option", { value: a }, AGE_LABELS[a])),
      );
      age.value = d.ageGroup;

      const sw = h("input", { type: "checkbox", role: "switch", id: nextId("sw") });
      sw.checked = d.described;
      sw.addEventListener("change", () => {
        d.described = sw.checked;
        d.modeTouched = true;
      });
      age.addEventListener("change", () => {
        d.ageGroup = age.value as AgeGroup;
        if (!d.modeTouched) {
          d.described = YOUNG.includes(d.ageGroup);
          sw.checked = d.described;
        }
      });
      if (!d.modeTouched) {
        d.described = YOUNG.includes(d.ageGroup);
        sw.checked = d.described;
      }

      const remove = button(
        "Remove",
        () => {
          drafts.splice(i, 1);
          draw();
          addBtn.focus();
        },
        {
          ariaLabel: `Remove ${d.name || `person ${i + 1}`}`,
        },
      );
      remove.disabled = drafts.length <= 1;

      return h("fieldset", { class: "person" }, [
        h("legend", {}, `Person ${i + 1}`),
        nf.root,
        field("Role", role, "Savta and Saba appear only in the last pictures: the whole family together today.").root,
        field("Age group", age).root,
        h("div", { class: "check" }, [
          sw,
          h("label", { for: sw.id }, "Draw from a description only (no photo sent to the picture service)"),
        ]),
        remove,
      ]);
    }

    const next = button(
      "Next",
      async () => {
        errHolder.replaceChildren();
        let bad = false;
        for (const d of drafts) {
          const n = d.name.trim();
          const set = nameErrors.get(d.key);
          if (!n || n.length > NAME_MAX) {
            set?.(!n ? "Enter a first name." : `Use at most ${NAME_MAX} characters.`);
            bad = true;
          }
        }
        if (bad) {
          focusFirstInvalid(list);
          return;
        }
        const taken = new Set<string>(drafts.flatMap((d) => (d.id ? [d.id] : [])));
        const people: PersonInput[] = drafts.map((d) => {
          if (!d.id) {
            d.id = deriveId(d.name.trim(), taken);
            taken.add(d.id);
          }
          return {
            id: d.id,
            name: d.name.trim(),
            role: d.role,
            ageGroup: d.ageGroup,
            mode: d.described ? "described" : "reference",
          };
        });
        next.disabled = true;
        try {
          const order = ctx.order;
          if (!order) throw new Error("No order yet. Go back to the first step.");
          ctx.setOrder(
            await ctx.api.putFamily(order.orderId, {
              people,
              titleLine: order.family.titleLine,
              dedication: order.family.dedication,
            }),
          );
          await ctx.go("photos");
        } catch (e) {
          errHolder.replaceChildren(errorBox(e));
          errHolder.scrollIntoView?.({ block: "nearest" });
        } finally {
          next.disabled = false;
        }
      },
      { primary: true },
    );
    const back = backButton(() => void ctx.go("start"));

    draw();
    root.append(
      list,
      h("div", { class: "actions" }, [addBtn]),
      errHolder,
      h("div", { class: "actions" }, [back, next]),
    );
    return root;
  },
};
