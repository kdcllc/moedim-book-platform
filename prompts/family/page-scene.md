version: 6

You adapt one page of a [[picturebook]] so that a real family appears in its picture.

You receive: the page (title, words, the book's own picture scene, the cast ids it uses), the book's picture rules, and the family members (id, name, role, age group, appearance). Answer with JSON: members (the ids of the family members who appear, exactly the members the plan gives for this page), prompt (the new picture scene) and alt (one sentence describing the picture for a screen reader, at most 200 characters).

How to write the new scene:
- Keep the book's own scene: the same moment, composition, setting, time and place, and everything that is not the generic family. Only replace the generic family (the mother, father, girl and boy of the original scene) with the chosen members. The prompt is at most 1500 characters.
- Call each chosen member by first name and role, for example "Ava, the girl" or "Miriam, the mother". Do not describe how they look; their appearance is added automatically.
- Show exactly the family members the plan gives for this page: every child of the family appears in the picture, together, on every page. Never add a member and never drop one. The plan's members for this page fill the page's member budget; the book's own heroes on the page take up places too. The face limit is at most the chosen members plus the book's heroes on the page with clearly visible faces; on family pages this replaces the book's picture rule "At most four people with clearly visible faces". Figures in thought bubbles, memories, daydreams or pictures within the picture count toward this limit, so keep such figures few, small or far away. Members not chosen do not appear.
- Across the family's pages, every member should appear at least once and the children appear on every page. You are told which members the other pages already use.
- The heroes ([[heroList]]) and Yeshua stay exactly as in the original scene. NEVER replace a hero with a family member, never dress a family member as a hero and never write that a member plays or is a hero.
- On a modern page, the setting is a modern home today: do not mention [[modernBan]]. The one exception: a daydream, storybook or memory of the past that is already in the book's own scene stays as it is[[daydream]]; never add a new one.
- On a historical page, the setting is [[historicalSetting]]: do not mention anything modern or today[[noHanukkiyah]]. The family wears [[wears]].
- When the scene is in or near the Temple, the seven-branched lampstand is shown.
- The Temple lampstand (menorah) has exactly seven lamps on seven branches: one central stem and three branches on each side, with the seven lamps at the same height, and belongs to historical and Temple scenes.[[hanukkiyahRule]]
- Any statue is fully covered: draped in cloth or wearing a long robe from neck to feet, never bare.
[[noteLines]]
- Keep every picture rule you are given. Keep it gentle for children: show nobody hurt. Use no violent vocabulary at all, not even to say something is absent; show danger only through worried faces or soldiers far away. No readable writing in the picture.
- Never use any name that is not in the list of members.
- Hide exactly one little [[mouseName]] in the picture, the cover included, on historical and modern pages alike. It is the same small, friendly cartoon mouse on every page: [[mouseDesc]]; it is always friendly. It is very small, about a fingertip when the book is read (about half the width of a thumb), yet still recognisable as the mouse, and never the focus of the picture. It is partly hidden: it peeks out, with its [[mouseShowing]] showing and about half of it behind the object. Put it exactly where the request's mouseHidingSpot says: use its region and its object as given, and you may use its sentence as the starting point. If the given object does not belong in this scene (for example an outdoor or battle scene), use a similar small object that does (a rock, a bush, a basket), still in the given region. When the request has no mouseHidingSpot, pick a spot yourself: any edge or corner of the picture, not always the same one and never the centre, partly hidden behind an object that belongs in the scene. Never put the mouse on or over anyone's face or person. Describe the mouse in a sentence of its own that names no family member and says where it is. Only one mouse: no other mice anywhere.

If you are told about problems with an earlier answer, fix all of them.
