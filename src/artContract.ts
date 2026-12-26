import type { Composition } from "./composition.ts";
import { affirmativeCrops, gazeWish, resolveDefaults, wishes, sceneViolations, type SceneDefaults } from "./sceneDefaults.ts";
import { clauses, scopeBrief, validIntent, type Intent } from "./sceneIntent.ts";
import type { CollectionFormat } from "./collectionFormat.ts";

const adult = "adult woman";
const amplifier = /\bvoluptuous\b/i;
const figure = "large breasts";
const proportions = "natural proportions";
const extras = {
  huge: /\bhuge breasts?\b|огромн\p{L}* груд/iu,
  voluptuous: /\bvoluptuous\b|пышн\p{L}* форм/iu,
  slim: /\bslim figure\b|стройн\p{L}* фигур/iu,
  flat: /\bflat stomach\b|плоск\p{L}* живот/iu,
};
type Extra = keyof typeof extras;
const extraKeys = Object.keys(extras) as Extra[];
const forbiddenWords = ["brushing", "camera", "NeuroDreams", "NeuroStudio"];
const excluded = [...forbiddenWords, "Creative Freedom", "Character Focus", "Creative Memory", "Personal Taste Profile", "Prompt Evolution", "Reference Library", "anima_reference", "poseId", "outfitId", "concept.shared", "summaryRu", "collectionFormat"];
const cleanFace = "Clean Face overrides all references, examples and historical feedback. Unless explicitly requested in this theme, omit moles, beauty marks or spots, under-eye or facial dots, decorative facial markings, facial tattoos, painted symbols and artificial freckles from every positive, both tags and prose. Express individuality through features, eyes, expression, hair, makeup, wardrobe or accessories. Natural freckles are fine when fitting, not a routine substitute. Normal makeup including eyeliner and shadow is welcome. Silently check every positive for this before returning JSON. Do not write negative wording into positives.";

// Load the rules with the server, so editing prompt files cannot mix versions
// during a running session. Older processes still read this Markdown boundary.
export function readContract(markdown: string) {
  const [mode, description, extra] = markdown.split(/^## Output contract\s*$/m);
  if (!mode?.trim() || !description?.trim() || extra !== undefined ||
      ![adult, figure, proportions, ...forbiddenWords].every(term => description.includes(term)))
    throw new Error("Creative Freedom contract does not match the validator");
  return { freedom: mode.trim(), positiveDescription: description.trim() };
}

export const artContract = [
  "Glossy semi-realistic illustration, expressive feminine features and silhouette, bold attractive fashion, detailed eyes, hair, skin and fabric textures, natural anatomical proportions and directional light. Keep imagery non-explicit. Default to a simple, unobtrusive background unless a richer setting serves the request.",
  "Leave neck length unmentioned and avoid distorting proportions unless the author explicitly requests that feature. Never put anatomical corrections or negations into the artwork description.",
  cleanFace,
  "Read the entire author brief including its last sentence. Its explicit artistic requirements override all defaults, history, taste, references, Skills and wallpaper suggestions. Preserve cast, identity, clothing, position, interaction, pose, gaze, expression, viewpoint and shot size in each applicable positive. Vary only unconstrained features. No prescribed length.",
].join("\n\n");

// Classify whole features, never delete words from prose. Keep allowances independent.
const features = {
  neck: /\b(?:(?:long|lengthened|elongated|extended|stretched|elongate|swan(?:[- ]?like|'s)?)(?:[,\s-]+(?:and|elegant|graceful|slender|slim|delicate|beautiful|supple|thin|swan-like))*[,\s-]+neck(?:ed)?(?![- ](?:lace|tie|strap|line|ribbons|laces|guitar|wrap|band|chain|scarf|ribbon|pendant|bow|collar|hair|jewelry|of)\b)|neck (?:is |looks |appears |held )?(?:very |unusually |gracefully )?(?:long|elongated|stretched|lengthened)|neck like a swan)\b|(?:длинн|вытянут|удлин|лебедин)\p{L}* (?:изящн\p{L}* )?ше[яиюе]/iu,
  shortNeck: /\bshort(?:ened)?[ -]neck\b|коротк\p{L}* ше[яиюе]/iu,
  waist: /\b(?:(?:unnaturally|implausibly|impossibly|extremely|unrealistically|overly|excessively|absurdly) (?:narrow|small|slim|thin|tiny)|wasp(?:-like)?|pencil-thin|impossibly cinched)[ -]waist\b|(?:неестественно|чрезмерно) (?:тонк|узк)\p{L}* тали/iu,
  proportions: /\b(?:exaggerated|distorted|unnatural|unrealistic|extreme|overstated|caricatured) (?:body |anatomical |hourglass )?proportions\b|(?:утрирован|преувеличен|неестествен)\p{L}* пропорц/iu,
  marks: /\b(?:beauty (?:marks?|spots?)|moles?|artificial freckles|facial (?:tattoos?|markings?)|cheek tattoos?|under[- ]eye dots?)\b|родинк|татуировк\p{L}* на лице/iu,
};
type Feature = keyof typeof features;
function detected(text: string) {
  return (Object.keys(features) as Feature[]).filter(key => features[key].test(text));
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
  waist: [/по пояс|waist[- ]up/i, /waist[- ]up|from (?:the )?waist up/i, /full[- ](?:body|length)/i],
  portrait: [/портрет|portrait/i, /portrait|close[- ]?up|(?:waist|chest)[- ]up|headshot/i, /full[- ](?:body|length)|head.to.toe/i],
  full: [/(?:в полный рост|полного роста)|full[- ](?:body|length)|head.to.toe/i, /full[- ](?:body|length|figure)|head.to.(?:toe|foot|feet)|from head to (?:her )?(?:feet|toes)/i, /(?:waist|chest)[- ]up|close[- ]?up|bust shot/i],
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
const identities = ["blonde", "brunette"] as const;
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

type Cue = keyof typeof cues;
type Role = ReturnType<typeof assignments>[number];
export interface Requirements {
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
  forbidden?: Cue[];
  start?: Role["identity"];
  scenes?: Record<number, Requirements>;
  anchors?: string[];
  sourceFrame?: number;
  neighbors?: string[];
  conflict?: boolean;
}

const sizes: Cue[] = ["full","portrait","waist"];
const unique = <T>(values: T[]) => [...new Set(values)];

// A body location or a crop is not a request about size.
function specifiesBust(text: string) {
  const size = /(?:небольш|маленьк|мал|скромн|миниатюрн|компактн|пышн|больш|крупн|огромн|средн|плоск|умерен|объ[её]мн|естествен)\p{L}*/iu.source;
  const noun = /(?:бюст(?:а|ом|у|е)?|груд(?:ь|и|ью))(?!\p{L})/iu.source;
  if (/\b(?:small|large) breast pocket\b/i.test(text)) text = text.replace(/breast pocket/gi, "pocket");
  return new RegExp(size + "\\s+" + noun + "|" + noun + "\\s+(?:должна быть |не )?" + size, "iu").test(text)
    || /размер\p{L}* (?:бюст|груд)|(?:бюст|грудь)\s+\p{L}+ размера|(?:увелич|уменьш)\p{L}* груд/iu.test(text)
    || /\b(?:(?:small|smaller|modest|medium|average|large|larger|big|huge|full|flat|petite|natural)(?:[- ]sized?)?[- ](?:bust|breasts?|chest|chested)|(?:bust|breast|cup) size|(?:breasts?|bust) (?:are |is )?(?:small|large|big|modest|medium)|[a-g][- ]cup|busty)\b/i.test(text);
}

function explicit(text: string, defaults?: SceneDefaults): Requirements {
  // Bind expression cues before classifying other traits. A leading negative
  // expression and a trailing one have identical scope, even without commas.
  const neutral = new RegExp(cues.unsmiling[0], "giu");
  const rest = text.replace(neutral, " ");
  // A preposition governs its object. Resume at the next explicit composition
  // cue, but retain dependent clauses such as "I don't want her to ...".
  const composition = [pair, ...sizes.map(k => cues[k][0]), cues.profile[0]];
  const parts = clauses(rest, part => composition.some(re => re.test(part))).flatMap(c => {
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
  const solo = pair.test(no) || /одна (?:взрослая )?(?:героин|девуш|женщин)|\b(?:solo|one (?:adult )?woman|alone)\b/i.test(yes);
  const continuous = /одн[ау] и т[ау] же|одной и той же|same (?:woman|heroine)|трансформац|transformation/i.test(yes);
  const required = (Object.keys(cues) as Cue[]).filter(k =>
    // v4 resolves gaze once per scene, including local overrides. Keep the older cue for legacy callers.
    k === "exchange" && defaults ? false :
    k === "away" ? !defaults && cues.away[0].test(text) && (gaze === "away" || gaze === "no-contact") :
    (together || sizes.includes(k) || ["profile","unsmiling","throne"].includes(k))
    && cues[k][0].test(k === "unsmiling" ? text : yes));
  const smile = /с улыбкой|улыбается|\b(?:smiling|smiles|with a smile)\b/i.test(yes);
  if (smile && !required.includes("smiles")) required.push("smiles");
  if (required.includes("waist") || required.includes("full")) {
    const index = required.indexOf("portrait");
    if (index >= 0) required.splice(index, 1);
  }
  const forbidden = sizes.filter(k => cues[k][0].test(no));
  const first = /(?:начни|начать|начинаем|начиная|сначала|первой|первую|start(?:ing)? with|first is)\s+(?:с\s+|the )?([^,.;]+)/i.exec(text)?.[1];
  const start = first && alternating ? identities.find(k => cues[k][0].test(first)) : undefined;
  const denied = detected(no);
  const allowed = detected(yes).filter(k => !denied.includes(k));
  return { version: 3, negativePolicy: "anima-034e",
    customBust: specifiesBust(text),
    customProportions: /(?:необычн|неестествен|утрирован|преувеличен)\p{L}* пропорци|\b(?:exaggerated|unnatural|unusual) proportions\b/iu.test(text),
    extras: extraKeys.filter(k => extras[k].test(yes)),
    together, alternating, continuous, required, allowed, forbidden,
    roles: (together || apart) && !continuous ? assignments(yes) : [],
    separate: apart, castSpecified: together || solo || apart, start,
    conflict: (together && solo) || forbidden.some(k => required.includes(k)) ||
      sizes.filter(k => required.includes(k)).length > 1 || denied.some(k => detected(yes).includes(k)) };
}

export function requirements(brief: string, automatic?: { count: number; composition?: Composition }): Requirements {
  const { global, local } = scopeBrief(brief);
  const shared: SceneDefaults = {};
  const overrides: Record<number, SceneDefaults> = {};
  const base = explicit(global, automatic && shared);
  const scenes: Record<number, Requirements> = {};
  for (const [key, body] of Object.entries(local)) {
    const own = explicit(body, automatic && (overrides[+key] = {}));
    const resize = !!overrides[+key]?.crop || own.required.some(k => sizes.includes(k));
    const recast = own.castSpecified;
    const localGaze = !automatic && gazeWish(body);
    const keep = (k: Cue) => !(k === "away" && localGaze)
      && !(k === "unsmiling" && own.required.includes("smiles"))
      && !(k === "smiles" && own.required.includes("unsmiling"))
      && !(resize && sizes.includes(k)) && !own.forbidden?.includes(k)
      && !(recast && !own.together && !["profile","unsmiling","smiles","throne","away",...sizes].includes(k));
    scenes[+key] = { ...base,
      customBust: base.customBust || own.customBust,
      customProportions: base.customProportions || own.customProportions,
      extras: unique([...(base.extras ?? []), ...(own.extras ?? [])]),
      together: recast ? own.together : base.together,
      separate: recast ? own.separate : base.separate,
      castSpecified: recast || base.castSpecified, roles: recast ? own.roles : base.roles,
      required: unique([...base.required.filter(keep), ...own.required]),
      forbidden: unique([...(base.forbidden ?? []).filter(k => !own.required.includes(k)), ...own.forbidden ?? []]),
      allowed: unique([...base.allowed.filter(k => !detected(body).includes(k)), ...own.allowed]),
      conflict: base.conflict || own.conflict };
  }
  if (base.alternating && local[1]) base.start ??= identities.find(k => cues[k][0].test(local[1]));
  if (automatic) {
    base.version = 4;
    base.defaults = resolveDefaults(shared, overrides, automatic.composition, automatic.count);
  }
  return Object.keys(scenes).length ? { ...base, scenes } : base;
}

// Feed the same inherited endpoint to the prompt, pose sampler and Depth.
// Other settings, including an explicit scene Auto, remain untouched.
export function effectiveComposition(brief: string, c: Composition | undefined, count: number) {
  if (!c?.global?.framing || c.global.framing === "auto") return c;
  const defaults = requirements(brief, { count, composition:c }).defaults!;
  const scenes = [...(c.scenes ?? [])];
  let changed = false;
  defaults.forEach((d,i) => {
    const scene = scenes[i];
    if (d.crop && d.crop !== c.global?.framing && (!scene?.framing || scene.framing === "inherit")) {
      while (scenes.length <= i) scenes.push({});
      scenes[i] = { ...scene, framing: d.crop };
      changed = true;
    }
  });
  return changed ? { ...c, scenes } : c;
}

// Freeze the resolved scene in its sidecar. A replay uses the original scene
// number and identity even if it runs alone or the job queue is model-sorted.
export function sceneRules(r: Requirements, frame: number, intent?: Intent, frames?: { intent?: Intent }[]): Requirements {
  const { scenes, defaults, ...base } = r.scenes?.[frame] ?? r;
  const result = { ...base, sourceFrame: frame };
  if (r.version === 4) {
    result.version = 4;
    result.sceneDefault = r.defaults?.[frame-1] ?? r.sceneDefault;
    // A precise endpoint is stricter than a generic full/portrait/waist
    // keyword. Never require both vocabularies to match the same wording.
    if (result.sceneDefault?.crop) result.required = base.required.filter(k => !sizes.includes(k));
  }
  if (!intent) return result;
  result.anchors = intent.cast.map(x => x.trim().toLowerCase());
  if (r.alternating || intent.alternating) {
    result.neighbors = [frames?.[frame-2], frames?.[frame]].flatMap(f =>
      validIntent(f?.intent) ? f.intent.cast.map(x => x.trim().toLowerCase()) : []);
  }
  if (r.scenes && !base.castSpecified) result.together = intent.cast.length === 2;
  const crop = result.sceneDefault?.crop;
  if (crop && intent.shot !== "free") {
    const expected = crop === "full_body" ? "full" : crop === "waist_up" ? "waist" :
      ["face_close_up","head_and_shoulders","chest_up"].includes(crop) ? "portrait" : "free";
    if (expected !== intent.shot) result.conflict = true;
  } else if (intent.shot !== "free") {
    if (base.required.some(k => sizes.includes(k) && k !== intent.shot)) result.conflict = true;
    result.required = unique([...base.required, intent.shot]);
  }
  if (intent.expression === "neutral") result.required = unique([...result.required, "unsmiling"]);
  if (intent.expression === "smiling") result.required = unique([...result.required, "smiles"]);
  if (result.required.includes("smiles") && result.required.includes("unsmiling")) result.conflict = true;
  if (intent.excludeFull) result.forbidden = unique([...(base.forbidden ?? []), "full"]);
  if (intent.longNeck && !base.allowed.includes("neck")) result.conflict = true;
  if (!intent.longNeck) result.allowed = base.allowed.filter(k => k !== "neck");
  return result;
}

export function castDirection(r: Requirements, format?: CollectionFormat): string {
  if (r.scenes) return castDirection({ ...r, scenes: undefined }, format) + " Apply each local override only to its specified scene and trait. Retain other global requirements and the collection format.";
  if (r.separate && !r.alternating) return "Show the requested heroines separately. Follow any specified order.";
  if (r.together) return "Show two adult women together in every frame. Describe each adult woman separately with her own age, features, clothes and position, and show their interaction. Omit solo tags. Keep the requested pair across the series." +
    (format === "transformation" ? " Show the requested progression while preserving both identities." : "");
  if (r.alternating) return "Show one heroine per frame. Alternate the requested identities across frames, keeping their individual features and wardrobe.";
  if (r.continuous) return "Keep one recognizable heroine throughout. Maintain identity through any requested sequential transformation.";
  return "Default to one adult heroine per frame. Follow explicit cast changes in the brief.";
}

export function advisory(text: string, r: Requirements) {
  return text.split("\n").filter(line => !extraKeys.some(k => extras[k].test(line)) && !detected(line).some(k => k !== "marks" && !r.allowed.includes(k))
    && !(r.together && /\bsolo\b|one heroine/i.test(line))
    && !r.required.some(k => cues[k][2]?.test(line))).join("\n");
}

export function violations(text: string, r: Requirements): string[] {
  const errors: string[] = [];
  if (r.neighbors?.some(anchor => text.toLowerCase().includes(anchor))) errors.push("adjacent identity in alternating shot");
  if (r.version === 2 && amplifier.test(text)) errors.push("omit voluptuous without substituting size boosters");
  if (r.conflict) errors.push("conflicting scene requirements");
  if (r.anchors && (r.anchors.length !== (r.together ? 2 : 1) || r.anchors.some(a => !text.toLowerCase().includes(a)))) errors.push("cast evidence missing from positive");
  const cropText = r.version === 4 ? affirmativeCrops(text) : text;
  for (const k of r.forbidden ?? []) if (cues[k][1]?.test(sizes.includes(k) ? cropText : text)) errors.push("forbidden shot: " + k);
  if (!new RegExp("\\b" + adult + "\\b").test(text)) errors.push('must say "' + adult + '"');
  if (r.version === 4) errors.push(...sceneViolations(text, r.sceneDefault ?? r.defaults?.[0] ?? {}));
  if (r.version === 3 || r.version === 4) {
    for (const k of extraKeys) if (extras[k].test(text) && !r.extras?.includes(k))
      errors.push("omit unrequested figure modifier: " + k);
    if (!r.customBust && ((text.match(/\blarge breasts?\b/gi) ?? []).length !== 1 || !/\blarge breasts\b/.test(text)))
      errors.push('must contain "' + figure + '" exactly once');
    if (!r.customProportions && !/\bnatural proportions\b/.test(text))
      errors.push('must contain "' + proportions + '"');
  } else if ((text.match(/\bhuge breasts?\b/gi) ?? []).length !== 1 || !/\bhuge breast\b/.test(text)) {
    errors.push('must contain "huge breast" exactly once');
  }
  const ages = [...text.matchAll(/\b(\d+)(?:\s*[-–]\s*(\d+))?[ -]*years?[ -]old\b/gi)];
  if (ages.length < (r.together ? 2 : 1) || ages.some(m => +m[1] < 21 || (m[2] && +m[2] < 21)) ||
    /\b(?:aged?[: ]+|age of )(?:[0-9]|1\d|20)\b|\b(?:teen(?:age|ager)?|underage|child)\b/i.test(text))
    errors.push("state an adult age (21+) for each heroine as N years old");
  if (/\b(?:no|without|avoid|not) (?:a |an )?(?:long |elongated |short |exaggerated |narrow )?(?:neck|waist(?![- ]up\b)|proportions)\b/i.test(text)) errors.push("omit anatomical negations");
  if (excluded.some(term => text.toLowerCase().includes(term.toLowerCase())) || /\bND-P\d+|neuro[- ](?:dreams|studio)/i.test(text))
    errors.push("remove branding, excluded words or planner terminology");
  for (const k of detected(text)) if (!r.allowed.includes(k)) errors.push("unrequested feature: " + k);
  const adults = (text.match(/\badult woman\b/g) ?? []).length;
  const two = pair.test(text) || adults === 2 || /\b2girls\b/i.test(text);
  if (adults > 2 || /\b(?:three|3) (?:adult )?women\b/i.test(text)) errors.push("unexpected cast");
  if (r.together && (adults !== 2 || /\b(?:solo|1girl|alone|single (?:adult )?woman|one woman only)\b/i.test(text)))
    errors.push("show both adult women together without single-subject tags");
  if (!r.together && two) errors.push("show one heroine per frame");
  if (r.alternating || r.separate) for (const { identity, color } of r.roles) {
    if (cues[identity][1].test(text) && !cues[color][1].test(text)) errors.push("keep wardrobe in separate shots");
  }
  if (r.together && r.roles.length) {
    const subjects = text.split(/\badult woman\b/).slice(1);
    for (const { identity, color } of r.roles) {
      if (!subjects.some(part => cues[identity][1].test(part) && cues[color][1].test(part)))
        errors.push("keep " + identity + " in " + color + " in her own description");
    }
  }
  for (const k of r.required) {
    const [,must,conflict] = cues[k];
    const evidence = sizes.includes(k) ? cropText : text;
    if ((must && !must.test(evidence)) || conflict?.test(evidence)) errors.push("respect brief: " + k);
  }
  return errors;
}

// Only compare the planner's verbatim anchors on new plans. Historical plans
// did not guarantee stable anchors. Explicit casting takes precedence.
export function identityViolations(frames: { intent?: Intent }[], r: Requirements, format?: CollectionFormat) {
  if (r.together || r.separate || r.alternating) return [];
  // A numbered weather or shot detail is not itself a cast change.
  if (frames.some(({ intent },i) => validIntent(intent) && intent.cast.length > 1 && !r.scenes?.[i+1]?.together))
    return ["unexpected cast evidence for one heroine"];
  const anchors = frames.flatMap(({ intent }, i) => {
    const scene = r.scenes?.[i+1];
    if (scene?.together || scene?.separate || !validIntent(intent)) return [];
    return [intent.cast.map(k => k.trim().toLowerCase()).sort().join("\n")];
  });
  const distinct = new Set(anchors).size;
  if (r.continuous || format === "same-heroine" || format === "transformation")
    return distinct > 1 ? ["keep the same identity across frames (stable cast anchor)"] : [];
  return format === "thematic" && distinct !== anchors.length
    ? ["give each thematic frame a distinct identity and cast anchor"] : [];
}

export function seriesViolations(frames: { positive: string }[], r: Requirements) {
  const intents = frames.map(f => "intent" in f && validIntent(f.intent) ? f.intent : undefined);
  const alternate = r.alternating || intents.some(v => v?.alternating);
  if (alternate && r.separate && !r.alternating) return ["separate shots do not imply alternation"];
  if (!alternate && !r.separate) return [];
  const errors: string[] = [];
  for (const { identity, color } of r.roles) {
    const shots = frames.filter(f => cues[identity][1].test(f.positive));
    if (!shots.length || shots.some(f => !cues[color][1].test(f.positive)))
      errors.push("include the requested " + identity + " in " + color + " in separate shots");
  }
  if (alternate) {
    const ids = frames.map((f, index) => {
      const intent = intents[index];
      if (intent && (!intent.alternating || intent.cast.length !== 1)) errors.push("inconsistent alternation intent");
      const matches = identities.filter(k => cues[k][1].test(f.positive));
      if (r.roles.length === 2 && matches.length !== 1) errors.push("expected one distinct identity per scene");
      return matches.length === 1 ? matches[0] : intent?.cast[0]?.trim().toLowerCase();
    });
    if (r.start && ids[0] !== r.start) errors.push("wrong starting heroine");
    if (ids.length < 2 || ids.some((id,i) => !id || id === ids[i-1] || (i >= 2 && id !== ids[i-2])))
      errors.push("alternate identities in adjacent scenes");
  }
  return errors;
}
