# Maccabee mouse: 3D-print reference prompts

The book's hidden mouse (see `prompts/family/page-scene.md`) made printable. Use prompt A to make the
reference images, then load them into an image-to-3D tool (for example Meshy, Tripo, Rodin or Hunyuan3D).
Prompt B is for tools that take text only.

## A. Character turnaround (image generation)

```
A character turnaround sheet of one small, friendly cartoon mouse, a little Maccabee from ancient Judea,
designed as a collectible figurine for 3D printing. Show the same mouse four times side by side, same size,
evenly spaced and not overlapping: front view, left side view, back view and three-quarter view.

The mouse: chubby, rounded body with a big head (chibi proportions, head about 40% of its height), large
round ears, big kind eyes, a small smile and a short snout. It stands upright on two feet with its feet
slightly apart on a round, flat base. It wears a simple knee-length Judean tunic tied with a belt, and plain
sandals. In its left hand it holds a tiny round shield against its side, touching the body. In its right
hand it holds a short, thick wooden spear held calmly at rest, pointing down, its tip resting on the base.
Its tail curls around its feet and lies flat on the base. Friendly and gentle, never fierce.

Made for printing: chunky, solid shapes with no thin or floating parts; every part (ears, tail, spear,
shield) is thick and joined to the body or the base; no fur strands, no loose cloth, no gaps between the
arms and the body; smooth surfaces with simple clear sculpted details. Clay or vinyl-toy look,
soft even studio lighting, neutral light grey seamless background, no shadows on the background, plain
matte grey material (no paint, no texture), orthographic view, no text, no labels, no other objects.
```

Single-view variant (some tools want one picture): replace the first paragraph with "A single
three-quarter front view of one small, friendly cartoon mouse, ... , centred, the whole figure and its base
in frame with space around it." and drop the list of views.

Painted variant (for a color print or a reference for hand painting): replace "plain matte grey material
(no paint, no texture)" with "soft painted colors: warm grey-brown fur, pink ears and nose, an off-white
linen tunic with a blue belt, a brown leather shield with a bronze rim, a wooden spear".

## B. Text-to-3D

```
Cute chibi cartoon mouse figurine, a little Maccabee from ancient Judea: big round ears, big kind eyes,
small smile, knee-length belted tunic, sandals, a tiny round shield held against its side, a short thick
wooden spear held at rest pointing down to the base, tail curled flat around its feet, standing on a round
flat base. Friendly, not fierce. Solid chunky printable shapes, all parts thick and attached, no thin or
floating parts, smooth surfaces, single watertight mesh.
```

## Print notes

- Target height 50-80 mm; at that size keep the spear and the ears at least 2 mm thick.
- The base (about 3 mm thick, slightly wider than the feet) keeps it standing and avoids supports under
  the feet; the spear resting on the base gives it a second support point.
- Check the generated mesh in the slicer for holes and thin walls; repair it (for example Meshmixer or the
  slicer's repair) before printing.
