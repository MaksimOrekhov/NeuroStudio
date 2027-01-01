import { briefCrops, normalizeShotNegation, isCrop, tight, type Crop, fullExtent, fullShot, waistShot, gazeWish, wishes, visualEvidence, type SceneDefaults } from "./sceneDefaults.ts";
import { clauses, scopeBrief } from "./sceneIntent.ts";

export const adult = "adult woman";
const amplifier = /\bvoluptuous\b/i;
export const figure = "large breasts";
export const proportions = "natural proportions";
const extras = {
  huge: /\bhuge breasts?\b|огромн\p{L}* груд/iu,
  voluptuous: /\bvoluptuous\b|пышн\p{L}* форм/iu,
  slim: /\bslim figure\b|стройн\p{L}* фигур/iu,
  flat: /\bflat stomach\b|плоск\p{L}* живот/iu,
};
export type Extra = keyof typeof extras;
export const extraKeys = Object.keys(extras) as Extra[];
export const BANNED = ["brushing", "camera", "framing", "twisted", "parted lips", "wide hips"];
export const forbiddenWords = ["brushing", "camera", "NeuroDreams", "NeuroStudio"];
const excluded = [...forbiddenWords, "Creative Freedom", "Character Focus", "Creative Memory", "Personal Taste Profile", "Prompt Evolution", "Reference Library", "anima_reference", "poseId", "outfitId", "concept.shared", "summaryRu", "collectionFormat"];

const features = {
  neck: /\b(?:(?:long|lengthened|elongated|extended|stretched|elongate|swan(?:[- ]?like|'s)?)(?:[,\s-]+(?:and|elegant|graceful|slender|slim|delicate|beautiful|supple|thin|swan-like))*[,\s-]+neck(?:ed)?(?![- ](?:lace|tie|strap|line|ribbons|laces|guitar|wrap|band|chain|scarf|ribbon|pendant|bow|collar|hair|jewelry|of)\b)|neck (?:is |looks |appears |held )?(?:very |unusually |gracefully )?(?:long|elongated|stretched|lengthened)|neck like a swan)\b|(?:длинн|вытянут|удлин|лебедин)\p{L}* (?:изящн\p{L}* )?ше[яиюе]/iu,
  shortNeck: /\bshort(?:ened)?[ -]neck\b|коротк\p{L}* ше[яиюе]/iu,
  waist: /\b(?:(?:unnaturally|implausibly|impossibly|extremely|unrealistically|overly|excessively|absurdly) (?:narrow|small|slim|thin|tiny)|wasp(?:-like)?|pencil-thin|impossibly cinched)[ -]waist\b|(?:неестественно|чрезмерно) (?:тонк|узк)\p{L}* тали/iu,
  proportions: /\b(?:exaggerated|distorted|unnatural|unrealistic|extreme|overstated|caricatured) (?:body |anatomical |hourglass )?proportions\b|(?:утрирован|преувеличен|неестествен)\p{L}* пропорц/iu,
  marks: /\b(?:beauty (?:marks?|spots?)|moles?|artificial freckles|facial (?:tattoos?|markings?)|cheek tattoos?|under[- ]eye dots?)\b|родинк|татуировк\p{L}* на лице/iu,
};
export type Feature = keyof typeof features;
export const featureKeys = Object.keys(features) as Feature[];
function detected(text: string) {
  return featureKeys.filter(key => features[key].test(text));
}

const pair = /(?:двое|пара) (?:взрослых )?(?:девушек|женщин|героинь)|(?:две|двух|двумя|2)(?:[\s-]+\p{L}+){0,5}\s+(?:девуш|женщин|героин|красавиц|подруг|сест[её]р)|\b(?:two|2|both)(?:[ -]+\w+){0,5} (?:women|heroines|ladies|girls|sisters|friends)\b|обе (?:вместе|в кадре)|вдво[её]м/iu;
const separate = /по очереди|по одной|в разных кадрах|в отдельных кадрах|не вместе|one (?:per|in each) (?:image|frame)|separate frames|different frames|one at a time/i;

// Match an action and its subject or object. A modifier of another noun
// (lighting, worlds, etc.) supplies no evidence about the order of the cast.
function alternates(text: string) {
  const people = String.raw`(?:heroines?|women|girls|ladies|characters?|blondes?|brunettes?|героин\p{L}*|девуш\p{L}*|женщин\p{L}*|персонаж\p{L}*|блондин\p{L}*|брюнет\p{L}*)`;
  const verb = String.raw`(?:\balternat(?:e|ing)\b|череду\p{L}*|чередова\p{L}*)`;
  const object = new RegExp(verb + " (?:between |the |two |adult |different |двух |две |взрослых |разных )*" + people, "iu");
  const subject = new RegExp(people + " (?:alternat(?:e|ing)(?: in| across|$|[.,])|take turns|чередуются|по очереди|попеременно)", "iu");
  return object.test(text) || subject.test(text) ||
    (pair.test(text) && /по очереди|попеременно|take turns|in alternat(?:e|ing) (?:frames|shots)/i.test(text));
}
const cues = {
  profile: [/строг\p{L}* (?:в )?профил|строго в профиль|strict (?:side )?profile/iu, /\bprofile\b/i, /front(?:al)? view|three.quarter|direct eye contact|looking at (?:the )?viewer/i],
  unsmiling: [/без\s+(?:\p{L}+\s+)?улыб\p{L}*|не\s+улыба\p{L}*|\b(?:no|without|not|never)\s+(?:a\s+)?smil(?:e|es|ing)\b|\bunsmiling\b/iu, null, /\b(?:smil(?:e|es|ing)|grin(?:s|ning)?|smirk(?:s|ing)?)\b/i],
  waist: [waistShot, /waist[- ]up|from (?:the )?waist up/i, fullExtent],
  portrait: [/портрет|portrait/i, /portrait|close[- ]?up|(?:waist|chest)[- ]up|headshot/i, fullExtent],
  full: [fullShot, fullExtent, /(?:waist|chest)[- ]up|close[- ]?up|bust shot/i],
  away: [/смотрит в сторону|взгляд в сторону|looking away|не смотрит на зрителя/i, /looking (?:away|aside|to the (?:left|right))|gaze (?:turned|averted|directed|to the side)|eyes (?:turned|averted)/i, /direct eye contact|looking at (?:the )?viewer/i],
  throne: [/на троне|on (?:a |the )?throne/i, /\bthrone\b/i, null],
  casino: [/казино|casino/i, /casino|poker|roulette/i, null],
  poker: [/покерн\p{L}* стол|poker table/iu, /poker table|poker felt/i, null],
  cards: [/игральн\p{L}* карт|playing cards/iu, /\bcards?\b/i, null],
  smiles: [/хитрые улыбки|sly smiles/i, /smil|smirk|grin/i, null],
  dress: [/вечернем платье|evening (?:gown|dress)/i, /dress|gown/i, null],
  blonde: [/блондинк|blonde/i, /\bblond(?:e)?\b/i, null],
  brunette: [/брюнетк|brunette/i, /brunette|(?:dark|black|brown)[ -](?:hair|bob|curls)/i, null],
  red: [/в красном|in (?:a )?red/i, /\b(?:red|scarlet|crimson|ruby|burgundy)\b/i, null],
  black: [/в ч[её]рном|in (?:a )?black/i, /\b(?:black|ebony|onyx|jet)\b/i, null],
  left: [/слева|on the left/i, /\bleft\b/i, null],
  right: [/справа|on the right/i, /\bright\b/i, null],
  exchange: [/смотрят друг на друга|look at each other/i, /each other|one another|eyes meet|exchange glances|lock eyes/i, null],
} as const;

// Bind unambiguous wardrobe assignments to their own subject. Keep free prose
// when no such assignment is present. Store only cue IDs, never the source brief.
export const identities = ["blonde", "brunette"] as const;
const wardrobe = ["red", "black"] as const;
function assignments(brief: string) {
  return identities.flatMap(identity => {
    const start = brief.search(cues[identity][0]);
    if (start < 0) return [];
    const phrase = brief.slice(start).split(/[.;\n]|\s+(?:и|and)\s+/i)[0];
    const colors = wardrobe.filter(color => cues[color][0].test(phrase));
    return colors.length === 1 ? [{ identity, color: colors[0] }] : [];
  });
}

export type Cue = keyof typeof cues;
// v4 keeps the historical full/waist IDs and uses the existing crop IDs for other boundaries.
export type Ban = Cue | Crop;
export function excludedEndpoints(key: Ban): Crop[] {
  if (key === "full") return ["full_body"];
  if (key === "waist") return ["waist_up"];
  if (key === "portrait") return tight;
  return isCrop(key) ? [key] : [];
}
const cropCue = (crop: Crop) => crop === "full_body" ? "full" : crop === "waist_up" ? "waist" : crop;
export type Role = ReturnType<typeof assignments>[number];
export interface Requirements {
  relaxedDefaults?: boolean;
  version: 1 | 2 | 3 | 4;
  defaults?: SceneDefaults[];
  sceneDefault?: SceneDefaults;
  negativePolicy?: "anima-034e";
  customBust?: boolean;
  customProportions?: boolean;
  extras?: Extra[];
  together: boolean;
  alternating: boolean;
  continuous: boolean;
  required: Cue[];
  roles: Role[];
  allowed: Feature[];
  separate?: boolean;
  castSpecified?: boolean;
  forbidden?: Ban[];
  start?: Role["identity"];
  scenes?: Record<number, Requirements>;
  anchors?: string[];
  sourceFrame?: number;
  neighbors?: string[];
  conflict?: boolean;
}

export const sizes: Cue[] = ["full","portrait","waist"];

// A body location or a crop is not a request about size.
function specifiesBust(text: string) {
  const size = /(?:небольш|маленьк|мал|скромн|миниатюрн|компактн|пышн|больш|крупн|огромн|средн|плоск|умерен|объ[её]мн|естествен)\p{L}*/iu.source;
  const noun = /(?:бюст(?:а|ом|у|е)?|груд(?:ь|и|ью))(?!\p{L})/iu.source;
  if (/\b(?:small|large) breast pocket\b/i.test(text)) text = text.replace(/breast pocket/gi, "pocket");
  return new RegExp(size + "\\s+" + noun + "|" + noun + "\\s+(?:должна быть |не )?" + size, "iu").test(text)
    || /размер\p{L}* (?:бюст|груд)|(?:бюст|грудь)\s+\p{L}+ размера|(?:увелич|уменьш)\p{L}* груд/iu.test(text)
    || /\b(?:(?:small|smaller|modest|medium|average|large|larger|big|huge|full|flat|petite|natural)(?:[- ]sized?)?[- ](?:bust|breasts?|chest|chested)|(?:bust|breast|cup) size|(?:breasts?|bust) (?:are |is )?(?:small|large|big|modest|medium)|[a-g][- ]cup|busty)\b/i.test(text);
}

function readScope(text: string, modern: boolean) {
  const defaults = modern ? {} as SceneDefaults : undefined;
  // Bind expression cues before classifying other traits. A leading negative
  // expression and a trailing one have identical scope, even without commas.
  const neutral = new RegExp(cues.unsmiling[0], "giu");
  const rest = text.replace(neutral, " ");
  // A preposition governs its object. Resume at the next explicit composition
  // cue, but retain dependent clauses such as "I don't want her to ...".
  const composition = [pair, ...sizes.map(k => cues[k][0]), cues.profile[0]];
  const parts = clauses(modern ? normalizeShotNegation(rest) : rest,
    part => composition.some(re => re.test(part)) || (modern && !!briefCrops(part).length)).flatMap(c => {
    // In a negated predicate the grammatical subject still names the cast.
    const predicate = /(?:чтобы|that|want)\s+(.+?)\s+(?:был[аио]?|быть|(?:to )?be|were|are)\s+(.+)$/u.exec(c.part);
    if (c.negative && predicate && pair.test(predicate[1]))
      return [{ part: predicate[1], negative: false }, { part: predicate[2], negative: true }];
    const prefix = /^(?:без|without|no)\s+(?:an?\s+)?/u.exec(c.part);
    if (!prefix) return [c];
    const object = c.part.slice(prefix[0].length);
    const offsets = composition
      .map(pattern => object.search(pattern)).filter(i => i >= 0);
    const boundary = Math.min(...offsets);
    if (!boundary || !Number.isFinite(boundary)) return [c];
    // A shot noun and its framing complement form one excluded object.
    // English modifiers likewise belong to the following shot noun.
    const head = object.slice(0, boundary).trim();
    if (/(?:^|\s)(?:кадр(?:а|ов)?|снимк(?:а|ов)|фото|изображени(?:я|й)|shot|shots|photo|photos)(?:\s+of)?$/u.test(head)
      || /^(?:(?:very|extreme|tight|close|wide|cropped|frontal)\s*)+$/u.test(head)) return [c];
    return [{ part: object.slice(0, boundary), negative: true },
      { part: object.slice(boundary), negative: false }];
  });
  const yes = parts.filter(c => !c.negative).map(c => c.part).join(". ");
  const no = parts.filter(c => c.negative).map(c => c.part).join(". ");
  const gaze = gazeWish(rest);
  if (defaults) Object.assign(defaults, wishes(text, yes, gaze));
  const alternating = alternates(yes);
  // Negating co-presence changes grouping, not the requested cast or order.
  const excludedTogether = /вместе|в (?:одном|общем) (?:кадре|снимке)|\btogether\b|in (?:one|the same|a single) (?:frame|shot|image|picture)/iu.test(no);
  const apart = alternating || separate.test(yes) || excludedTogether;
  const together = !apart && (pair.test(yes) || gaze === "mutual" ||
    identities.every(k => cues[k][0].test(yes)) && /вместе|у одного|за одним|together/i.test(yes));
  const solo = pair.test(no) || /одна (?:и та же )?(?:взрослая )?(?:героин|девуш|женщин|модель)|один (?:и тот же )?персонаж|\b(?:solo|(?:one|single|same) (?:adult )?(?:woman|heroine|character)|alone)\b/i.test(yes);
  const continuous = /одн[ау] и т[ау] же|одной и той же|same (?:woman|heroine)|трансформац|transformation/i.test(yes);
  const excludeViewer = cues.away[0].test(text) && (gaze === "away" || gaze === "no-contact");
  const required = (Object.keys(cues) as Cue[]).filter(k =>
    // v4 resolves gaze once per scene, including local overrides. Keep the older cue for legacy callers.
    k === "exchange" && defaults ? false :
    k === "away" ? !defaults && excludeViewer :
    (together || sizes.includes(k) || ["profile","unsmiling","throne"].includes(k))
    && cues[k][0].test(k === "unsmiling" ? text : yes));
  const smile = /с улыбкой|улыбается|\b(?:smiling|smiles|with a smile)\b/i.test(yes);
  if (smile && !required.includes("smiles")) required.push("smiles");
  if (required.includes("waist") || required.includes("full")) {
    const index = required.indexOf("portrait");
    if (index >= 0) required.splice(index, 1);
  }
  const forbidden: Ban[] = sizes.filter(k => cues[k][0].test(no));
  if (modern && no) for (const crop of briefCrops(no)) {
    const key = cropCue(crop);
    if (!forbidden.includes(key)) forbidden.push(key);
  }
  const first = /(?:начни|начать|начинаем|начиная|сначала|первой|первую|start(?:ing)? with|first is)\s+(?:с\s+|the )?([^,.;]+)/i.exec(text)?.[1];
  const start = first && alternating ? identities.find(k => cues[k][0].test(first)) : undefined;
  const denied = detected(no);
  const positive = detected(yes);
  const allowed = positive.filter(k => !denied.includes(k));
  const conflict: "cast" | Feature | undefined = together && solo ? "cast" : denied.find(k => positive.includes(k));
  const cropConflict = required.some(k => forbidden.includes(k)) || sizes.filter(k => required.includes(k)).length > 1
    || forbidden.some(k => defaults?.crop && excludedEndpoints(k).includes(defaults.crop));
  const rules: Requirements = { version: 3, negativePolicy: "anima-034e",
    customBust: specifiesBust(text),
    customProportions: /(?:необычн|неестествен|утрирован|преувеличен)\p{L}* пропорци|\b(?:exaggerated|unnatural|unusual) proportions\b/iu.test(text),
    extras: extraKeys.filter(k => extras[k].test(yes)),
    together, alternating, continuous, required, allowed, forbidden,
    roles: (together || apart) && !continuous ? assignments(yes) : [],
    separate: apart, castSpecified: together || solo || apart, start,
    conflict: !!conflict || cropConflict };
  return { rules, defaults, gaze, conflict, cropConflict, excludeViewer, mentioned: [...positive, ...denied],
    firstIdentity: identities.find(k => cues[k][0].test(text)) };
}

export type Scope = ReturnType<typeof readScope>;

/** The only consumer of numbered brief text. No raw phrases survive this step. */
export function parseBrief(text: string, modern = true) {
  const { global, local } = scopeBrief(text);
  const shared = readScope(global,modern);
  const scenes: Record<number, Scope> = {};
  for (const [number,body] of Object.entries(local)) scenes[+number] = readScope(body,modern);
  if (shared.rules.alternating) shared.rules.start ??= scenes[1]?.firstIdentity;
  return { shared, scenes };
}

export function advisory(text: string, r: Requirements) {
  return text.split("\n").filter(line => !extraKeys.some(k => extras[k].test(line)) && !detected(line).some(k => k !== "marks" && !r.allowed.includes(k))
    && !(r.together && /\bsolo\b|one heroine/i.test(line))
    && !r.required.some(k => cues[k][2]?.test(line))).join("\n");
}

// Both unversioned imports and v1–v4 read the same markers, with different policies.
function readMarkers(text: string) {
  const ages = [...text.matchAll(/\b(\d+)(?:\s*[-–]\s*(\d+))?[ -]*years?[ -]old\b/gi)];
  return {
    ageCount: ages.length,
    underage: ages.some(m => +m[1] < 21 || (m[2] !== undefined && +m[2] < 21)),
    figure: (text.match(/\blarge breasts?\b/gi) ?? []).length === 1 && /\blarge breasts\b/.test(text),
    proportional: /\bnatural proportions\b/.test(text),
  };
}

export function readUnversioned(text: string, negative: string) {
  const combined = (text + " " + negative).toLowerCase();
  return {
    ...readMarkers(text),
    adult: /\badult\b/i.test(text), woman: /\badult woman\b/i.test(text),
    count: (text.match(/\bhuge breast\b/gi) ?? []).length, plural: /huge breasts/i.test(text),
    banned: BANNED.filter(w => combined.includes(w)), lightBanned: /\b(?:brushing|camera)\b/i.test(text),
  };
}

/** One reading per positive at a trust boundary. Series checks reuse these facts. */
export function readPositive(text: string, version: Requirements["version"]) {
  const visual = version === 4 ? visualEvidence(text) : undefined;
  const cropText = visual?.crop.affirmative ?? text;
  const present = new Set<Ban>(), conflicts = new Set<Cue>();
  for (const key of Object.keys(cues) as Cue[]) {
    const evidence = sizes.includes(key) ? cropText : text;
    const must = cues[key][1];
    if (!must || must.test(evidence)) present.add(key);
    if (cues[key][2]?.test(evidence)) conflicts.add(key);
  }
  for (const crop of visual?.crop.found ?? []) present.add(cropCue(crop));
  const normalized = text.toLowerCase();
  const markers = readMarkers(text);
  const subjects = text.split(/\badult woman\b/).slice(1);
  const adults = subjects.length;
  return {
    visual, present, conflicts, adults,
    contains: (anchor: string) => normalized.includes(anchor),
    matchesRole: ({ identity, color }: Role) =>
      subjects.some(part => cues[identity][1].test(part) && cues[color][1].test(part)),
    features: detected(text), extras: extraKeys.filter(k => extras[k].test(text)),
    amplified: amplifier.test(text),
    figure: markers.figure,
    legacyFigure: (text.match(/\bhuge breasts?\b/gi) ?? []).length === 1 && /\bhuge breast\b/.test(text),
    proportional: markers.proportional,
    ageCount: markers.ageCount,
    invalidAge: markers.underage ||
      /\b(?:aged?[: ]+|age of )(?:[0-9]|1\d|20)\b|\b(?:teen(?:age|ager)?|underage|child)\b/i.test(text),
    anatomyNegated: /\b(?:no|without|avoid|not) (?:a |an )?(?:long |elongated |short |exaggerated |narrow )?(?:neck|waist(?![- ]up\b)|proportions)\b/i.test(text),
    excluded: excluded.some(term => normalized.includes(term.toLowerCase())) || /\bND-P\d+|neuro[- ](?:dreams|studio)/i.test(text),
    two: pair.test(text) || adults === 2 || /\b2girls\b/i.test(text),
    crowd: adults > 2 || /\b(?:three|3) (?:adult )?women\b/i.test(text),
    solo: /\b(?:solo|1girl|alone|single (?:adult )?woman|one woman only)\b/i.test(text),
  };
}
export type Positive = ReturnType<typeof readPositive>;
