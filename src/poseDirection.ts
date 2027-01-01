import { resolve } from "../web/src/poses/core.ts";
import { atFrame, fitsFamily, visible, type Control } from "../web/src/poses/control.ts";
import { catalog, framing } from "./poseControl.ts";
import type { Composition, ResolvedSettings } from "./composition.ts";


export function stagedComposition(s: Control, base?: Composition, resolved?: ResolvedSettings[]): Composition {
  return {
    ...base, scenes: s.rows.map((r, i) => {
      const original = base?.scenes?.[i] ?? {};
      const shot = framing(r.choice!);
      const previous = resolved?.[i]?.framing;
      if (!shot) return original;
      if (resolved?.[i]?.excludedCrops?.includes(shot) || (previous && previous !== shot &&
        !(previous === "wide_environmental_composition" && shot === "full_body")))
        atFrame(i, "Выбранное кадрирование противоречит крупности из брифа или настроек.");
      return previous ? original : { ...original, framing: shot };
    })
  };
}
const drape: Record<string, string> = {
  chair: "Match seat height to pelvis and supporting palm. Let the hem follow bent or crossed knees; consider slit and fabric tension.",
  kneeling: "Settle fabric around bent knees and respect folded footwear.",
  lying: "Let hair and fabric spread with gravity across the resting surface.",
  motion: "Carry the stride into hair, trailing fabric and light.",
  portrait: "Keep the face readable and separate gesture, jewelry and shoulders.",
  wall: "Place a wall at the contact side and respect the supporting limb.",
  floor: "Ground the pelvis and supporting arm, pool the hem on the floor.",
};
const conflicts: [RegExp, string[]][] = [
  [/^(walking|шагает|идёт|идет)$/i, ["motion"]],
  [/^(standing(?: naturally| with weight on one leg)?|стоит|стоя)$/i, ["standing", "portrait", "wall"]],
  [/^(kneeling|на коленях)$/i, ["kneeling"]],
  [/^(lying(?: on (the )?(side|back|bed))?|лёжа|лежит)$/i, ["lying"]],
  [/^(sitting|seated|sitting on a (chair|bench or ledge)|сидя|сидит)$/i, ["chair", "floor"]],
  [/^sitting on the floor$/i, ["floor"]],
  [/^leaning against a wall$/i, ["wall"]],
];
export function conflict(family: string, text: string, i: number, cropped: boolean, settings?: ResolvedSettings) {
  if (!fitsFamily(family, settings?.pose)) atFrame(i, "Поза не совпадает с опорой или положением тела в настройках.");
  const posture = text.match(/(?:^|[,.;\n]\s*|(?:woman|she|героиня|девушка|она)\s+)(kneeling|walking|sitting|standing|lying|стоит|лежит|сидит|идёт|идет|на коленях)(?=[\s,.]|$)/gi);
  const tokens = [...(posture ?? []).map(t => t.replace(/^(?:[,.;\n]|woman|she|героиня|девушка|она)\s*/i, "")), settings?.pose, settings?.framing, ...text.split(/[,;\n.]/)].filter(Boolean)
    .map(t => t!.trim().replaceAll("_", " ").replace(/^(?:поза|pose)\s*[:=-]\s*/i, ""));
  for (const t of tokens) if (conflicts.some(([re, allowed]) => re.test(t) && !allowed.includes(family)) ||
    (cropped && /^(full body|в полный рост)$/i.test(t)) || (!cropped && /^(face close up|chest up|waist up|head and shoulders)$/i.test(t)))
    atFrame(i, "Постановка противоречит указанию «" + t + "». Проверьте бриф и композицию.");
}
export function direction(s: Control) {
  const lines = s.rows.map((row, i) => {
    const c = row.choice!, { p, v } = resolve(catalog(), c)!;
    const { marks, corners } = visible(v, c);
    const swap = (t = "") => c.mirror ? t.replace(/\b(left|right)\b/gi, m => m.toLowerCase() === "left" ? "right" : "left").replace(/\.[LR]\b/g, m => m === ".L" ? ".R" : ".L") : t;
    const [a, b] = corners;
    const margins = [Math.min(a[0], b[0]), a[1], 1 - Math.max(a[0], b[0]), 1 - b[1]];
    const legsVisible = marks.some(m => m.label.startsWith("foot") && m.inside);
    const handsVisible = marks.some(m => m.label.startsWith("wrist") && m.inside);
    const contact = ({
      dreaming: "One knee raised, opposite leg extended to heel. Rest palm on abdomen.",
      siesta: "Distinct extended legs. Palm follows belly, no grasp.",
      "side-saddle": "Both palms support weight behind hips. Separate raised knee from long leg.",
      "rain-check": "Both palms touch the glass, empty hands, soft elbows.",
      "reaching-out": "One knee down, opposite sole planted.",
      "sand-dune": "One palm supports the body, the other stays open."
    } as Record<string,string>)[p.id];
    return JSON.stringify({
      contact: c.version===6 && handsVisible && legsVisible ? contact : undefined,
      frame: i + 1, sceneId: row.id, body: p.name, family: p.category, head: swap(p.head).replace(/\bcamera\b/gi, "viewer"), arms: handsVisible ? swap(p.hands) : undefined,
      legs: legsVisible ? swap(p.legs) : undefined, support: legsVisible || p.category !== "portrait" ? swap(p.support) : undefined, mood: p.mood, orientation: s.profile,
      yaw: v.angles[0] * (c.mirror ? -1 : 1), elevation: v.angles[1], mirrored: c.mirror,
      shot: framing(c) ?? "partial crop",
      occluded: marks.filter(m => m.inside && m.state === "possibly hidden").map(m => m.label),
      freeSpace: ["left", "top", "right", "bottom"].filter((_, j) => margins[j] > .15),
      outside: marks.filter(m => !m.inside).map(m => m.label), visible: marks.filter(m => m.inside && m.state !== "possibly hidden").map(m => m.label),
      risks: [...p.risks, ...v.projection.warnings].map(swap), styling: drape[p.category]
    });
  });
  return {
    ids: s.rows.map(r => r.id), text: `Fixed staging for every collection. Echo each sceneId on its frame only, never in the positive.
The map already sets scale, placement, head position and limb coordinates. Keep these out of the positive. Describe the surrounding materials and illumination continuously. For a recurring heroine repeat the same compact identity description verbatim in every frame, including adult age, hair color and style, eyes, facial features, build and signature accessories. Separate lighting tint from hair pigment. Keep fabric away from open hands while preserving the pose.
Use a brief pose cue for visible geometry. Preserve each visible resting hand or actual point of support. Do not invent reaching toward the viewer, invitations, palm displays, lifted arms, grasped clothing or unseen objects. Omit the words brushing and camera from the positive. Keep load-bearing or gesturing hands available for their intended contact. Fabric may follow the gesture but avoid replacing it with a prop or a grasp. Show distinct knee positions through the drape when relevant. Treat occlusions as such, do not invent extra visible limbs.
Use the geometry as physical context. Describe visible details naturally, omit invisible body parts, numbers and technical labels.
Respect compatible brief, gaze and expression. Avoid invented props, habitual fabric grabs, awkward fingers and face markings.
Respect occupied hands, bench height, dress length, footwear and hair around the fingers. Keep simple backgrounds simple. Design believable contact, cloth tension, hair and shadow. Styling notes are possibilities, not wardrobe assignments.
Vary silhouette within the pose, styling, palette, materials, expression and lighting around one concept.
Free permits surprise. Same Heroine preserves identity, Thematic explores different looks, Transformation evolves progressively.
${s.profile==="desktop" ? "Describe continuous scenery extending across the full width of the image. Keep the icon side visually quiet with the same lighting and perspective, avoiding terms like blank space or negative space." : s.profile==="mobile" ? "Let the background continue above the hair and keep the eyes and face below the clock area. Describe that area through the setting and lighting. Keep any eye detail together with the description of the face. No clock or UI in the artwork." : ""}
${lines.join("\n")}`
  };
}
