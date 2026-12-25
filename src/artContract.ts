import type { CollectionFormat } from "./collectionFormat.ts";

const adult = "adult woman";
const figure = "huge breast";
const forbiddenWords = ["brushing", "camera", "NeuroDreams", "NeuroStudio"];
const excluded = [...forbiddenWords, "Creative Freedom", "Character Focus", "Creative Memory", "Personal Taste Profile", "Prompt Evolution", "Reference Library", "anima_reference", "poseId", "outfitId", "concept.shared", "summaryRu", "collectionFormat"];
const cleanFace = "Clean Face overrides all references, examples and historical feedback. Unless explicitly requested in this theme, omit moles, beauty marks or spots, under-eye or facial dots, decorative facial markings, facial tattoos, painted symbols and artificial freckles from every positive, both tags and prose. Express individuality through features, eyes, expression, hair, makeup, wardrobe or accessories. Natural freckles are fine when fitting, not a routine substitute. Normal makeup including eyeliner and shadow is welcome. Silently check every positive for this before returning JSON. Do not write negative wording into positives.";

// Load the rules with the server, so editing prompt files cannot mix versions
// during a running session. Older processes still read this Markdown boundary.
export function readContract(markdown: string) {
  const [mode, description, extra] = markdown.split(/^## Output contract\s*$/m);
  if (!mode?.trim() || !description?.trim() || extra !== undefined ||
      ![adult, figure, ...forbiddenWords].every(term => description.includes(term)))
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
  neck: /\b(?:(?:long|lengthened|elongated|extended|stretched|elongate|swan(?:[- ]?like|'s)?)(?:[,\s-]+(?:and|elegant|graceful|slender|slim|delicate|beautiful|supple|thin|swan-like))*[,\s-]+neck(?:ed)?(?![- ](?:lace|tie|strap|line|ribbons|laces|guitar|wrap|band|chain|scarf|ribbon|pendant|bow|collar|hair|jewelry|of)\b)|neck (?:is |looks |appears |held )?(?:very |unusually |gracefully )?(?:long|elongated|stretched|lengthened)|neck like a swan)\b|(?:длинн|вытянут|удлин[её]н|лебедин)\p{L}* (?:изящн\p{L}* )?ше[яиюе]/iu,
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
const separate = /по очереди|по одной|в разных кадрах|в отдельных кадрах|не вместе|one (?:per|in each) (?:image|frame)|separate frames|different frames|one at a time|alternat(?:e|ing)/i;
const cues = {
  profile: [/строг\p{L}* (?:в )?профил|строго в профиль|strict (?:side )?profile/iu, /\bprofile\b/i, /front(?:al)? view|three.quarter|direct eye contact|looking at (?:the )?viewer/i],
  unsmiling: [/без улыб|не улыба|no smile|without (?:a )?smil|unsmiling/i, null, /\b(?:smil(?:e|es|ing)|grin(?:s|ning)?|smirk(?:s|ing)?)\b/i],
  full: [/в полный рост|full[- ](?:body|length)|head.to.toe/i, /full[- ](?:body|length|figure)|head.to.(?:toe|foot|feet)|from head to (?:her )?(?:feet|toes)/i, /(?:waist|chest)[- ]up|close[- ]?up|bust shot/i],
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

export function requirements(brief: string) {
  const alternating = separate.test(brief) && (pair.test(brief) || /разны[ех] героин|different (?:heroines|women)/i.test(brief));
  const together = !alternating && (pair.test(brief) ||
    /(?:блондинк|blonde)[^.!?]*(?:брюнетк|brunette)/i.test(brief) && /вместе|у одного|за одним|together/i.test(brief));
  const continuous = /одн[ау] и т[ау] же|одной и той же|same (?:woman|heroine)|трансформац|transformation/i.test(brief);
  const scoped = alternating || /(?:кадр|сцен)[аеу]?\s*№?\s*\d|(?:first|second|last) (?:frame|shot)|(?:frame|shot) \d|(?:первом|втором|последнем) кадре/i.test(brief);
  const requests = brief.split(/[,.;!\n]/).filter(s => !/(?:не надо|без |не нужно|не нужна|не хочу|не должно|не удлиняй|не делай|не добав|avoid |without |\bno )/i.test(s));
  const required = (Object.keys(cues) as (keyof typeof cues)[]).filter(k =>
    !scoped && (together || ["profile","unsmiling","full","throne","away"].includes(k)) && cues[k][0].test(brief));
  return { version: 1 as const, together, alternating, continuous, required, roles: (together || alternating) && !continuous ? assignments(brief) : [], allowed: detected(requests.join(". ")) };
}
export type Requirements = ReturnType<typeof requirements>;

export function castDirection(r: Requirements, format?: CollectionFormat) {
  if (r.together) return "Show two adult women together in every frame. Describe each adult woman separately with her own age, features, clothes and position, and show their interaction. Omit solo tags. Keep the requested pair across the series." +
    (format === "transformation" ? " Show the requested progression while preserving both identities." : "");
  if (r.alternating) return "Show one heroine per frame. Alternate the requested identities across frames, keeping their individual features and wardrobe.";
  if (r.continuous) return "Keep one recognizable heroine throughout. Maintain identity through any requested sequential transformation.";
  return "Default to one adult heroine per frame. Follow explicit cast changes in the brief.";
}

export function advisory(text: string, r: Requirements) {
  return text.split("\n").filter(line => !detected(line).some(k => k !== "marks" && !r.allowed.includes(k))
    && !(r.together && /\bsolo\b|one heroine/i.test(line))
    && !r.required.some(k => cues[k][2]?.test(line))).join("\n");
}

export function violations(text: string, r: Requirements): string[] {
  const errors: string[] = [];
  if (!new RegExp("\\b" + adult + "\\b").test(text)) errors.push('must say "' + adult + '"');
  if ((text.match(/\bhuge breasts?\b/gi) ?? []).length !== 1 || !new RegExp("\\b" + figure + "\\b").test(text))
    errors.push('must contain "' + figure + '" exactly once');
  const ages = [...text.matchAll(/\b(\d+)(?:\s*[-–]\s*(\d+))?[ -]*years?[ -]old\b/gi)];
  if (ages.length < (r.together ? 2 : 1) || ages.some(m => +m[1] < 21 || (m[2] && +m[2] < 21)) ||
    /\b(?:aged?[: ]+|age of )(?:[0-9]|1\d|20)\b|\b(?:teen(?:age|ager)?|underage|child)\b/i.test(text))
    errors.push("state an adult age (21+) for each heroine as N years old");
  if (/\b(?:no|without|avoid|not) (?:a |an )?(?:long |elongated |short |exaggerated |narrow )?(?:neck|waist|proportions)\b/i.test(text)) errors.push("omit anatomical negations");
  if (excluded.some(term => text.toLowerCase().includes(term.toLowerCase())) || /\bND-P\d+|neuro[- ](?:dreams|studio)/i.test(text))
    errors.push("remove branding, excluded words or planner terminology");
  for (const k of detected(text)) if (!r.allowed.includes(k)) errors.push("unrequested feature: " + k);
  const adults = (text.match(/\badult woman\b/g) ?? []).length;
  const two = pair.test(text) || adults === 2 || /\b2girls\b/i.test(text);
  if (adults > 2 || /\b(?:three|3) (?:adult )?women\b/i.test(text)) errors.push("unexpected cast");
  if (r.together && (adults !== 2 || /\b(?:solo|1girl|alone|single (?:adult )?woman|one woman only)\b/i.test(text)))
    errors.push("show both adult women together without single-subject tags");
  if (!r.together && two) errors.push("show one heroine per frame");
  if (r.together && r.roles.length) {
    const subjects = text.split(/\badult woman\b/).slice(1);
    for (const { identity, color } of r.roles) {
      if (!subjects.some(part => cues[identity][1].test(part) && cues[color][1].test(part)))
        errors.push("keep " + identity + " in " + color + " in her own description");
    }
  }
  for (const k of r.required) {
    const [,must,conflict] = cues[k];
    if ((must && !must.test(text)) || conflict?.test(text)) errors.push("respect brief: " + k);
  }
  return errors;
}

export function seriesViolations(frames: { positive: string }[], r: Requirements) {
  if (!r.alternating) return [];
  const errors: string[] = [];
  for (const { identity, color } of r.roles) {
    const shots = frames.filter(f => cues[identity][1].test(f.positive));
    if (!shots.length || shots.some(f => !cues[color][1].test(f.positive)))
      errors.push("include the requested " + identity + " in " + color + " in separate shots");
  }
  return errors;
}
