import { clauses } from "./sceneIntent.ts";

// A body landmark only gives a crop when it is the endpoint of an
// image extent. Bare prepositions also describe gestures and clothing.
function extent(landmark: string) {
  const subject = String.raw`(?:frame|shot|view|portrait|composition|image|crop)`;
  const start = String.raw`(?:\bhead (?:down )?(?:to|through)|\bframed (?:down )?(?:at|to|through)|\b${subject} (?:ends? |ending |cropped |cut off |extends? )?(?:at|to|through)|(?:^|[,.;:])\s*(?:cropped|cut off) at)`;
  return new RegExp(start + "(?: (?:the|her))? (?:" + landmark + ")\\b", "i");
}

const boundary = {
  head_and_shoulders: extent("shoulders?"),
  chest_up: extent("chest|bust"),
  waist_up: extent("waist"),
  head_to_mid_thigh: extent("(?:(?:mid|upper) )?thighs?"),
  knee_up: extent("knees?"),
  lower: extent("(?:upper )?hips?|lower (?:abdomen|belly)"),
};

const crops = {
  face_close_up: /\b(?:close ?up|head ?shot|tight portrait|face only)\b/i,
  head_and_shoulders: /\bhead and shoulders\b/i,
  chest_up: /\b(?:chest|bust) (?:up|shot|portrait)\b/i,
  waist_up: /\bwaist up\b/i,
  head_to_mid_thigh: /\b(?:(?:mid )?thigh up|mid thigh (?:crop|view|shot|composition))\b/i,
  knee_up: /\bknees? up\b/i,
  full_body: /\b(?:full[- ](?:body|figure)|full[- ]length(?=\s*(?:$|[.,;:]|(?:\w+ ){0,3}(?:view|shot|portrait|composition|image|illustration|depiction|photo|crop)\b))|head[- ]to[- ](?:her )?(?:toes?|foot|feet))\b/i,
};

// A standalone endpoint can be a whole scene instruction after scopeBrief.
// Inside a phrase it must describe a shot or its subject, not a nearby object.
function russianExtent(endpoint: string) {
  const subject = String.raw`(?<!\p{L})(?:кадр(?:а|е|ы|ирование)?|сцен[аеу]|портрет|план|снимок|фото|героин[яюи]|(?:девушк|женщин)[ауи]|покажи(?:те)?|показать|видн[аоы])`;
  const start = String.raw`(?:(?:^|\.)\s*:?\s*(?:и )?(?:(?:не|без) )?|${subject}:?\s+)`;
  return new RegExp(start + "(?:только |строго |именно )?(?:" + endpoint + ")(?!\\p{L})", "iu");
}

const endpoints = {
  head_and_shoulders: russianExtent("по плечи"),
  chest_up: russianExtent("по грудь|до груди"),
  waist_up: russianExtent("по пояс|до талии"),
  knee_up: russianExtent("по колен[ои]|до колен(?:а|ей)?"),
  head_to_mid_thigh: russianExtent("до середины бедра"),
};

// Legacy size cues also participate in inheritance and negation.
export const waistShot = new RegExp(endpoints.waist_up.source + "|\\bwaist[- ]up\\b", "iu");
export const fullShot = new RegExp("в полный рост|полного роста|" + crops.full_body.source, "i");
export const fullExtent = crops.full_body;

export type Crop = keyof typeof crops;
const cropKeys = Object.keys(crops) as Crop[];
export const isCrop = (id: string): id is Crop => Object.hasOwn(crops, id);
export const tight: Crop[] = ["face_close_up","head_and_shoulders","chest_up","waist_up"];
const lower = /\b(?:hips? up|(?:(?:upper )?hips|lower (?:abdomen|belly)) (?:visible|in (?:the )?frame)|three quarter length(?=\s*(?:$|[.,;:]|view|shot|portrait|composition)))\b/i;

// The same signed evidence drives both concrete endpoints and legacy size cues.
export function normalizeShotNegation(text: string) {
  return text.replace(/\b(?:isn|doesn|don|shouldn)['’]t\b/gi, "not")
    .replace(/\b(?:rather than|instead of)\b/gi, ", not ");
}

function affirmativeCrops(text: string) {
  const parts = clauses(normalizeShotNegation(text),
    part => Object.values(crops).some(c => c.test(part.replace(/-/g," "))) || lower.test(part));
  return parts.filter(p => !p.negative).map(p => p.part).join(". ");
}

function cropMatches(normalized: string) {
  return cropKeys.filter(key => crops[key].test(normalized)
    || (key !== "face_close_up" && key !== "full_body" && boundary[key].test(normalized)));
}

function cropEvidence(text: string) {
  const affirmative = affirmativeCrops(text);
  const normalized = affirmative.replace(/[\s–-]+/g, " ");
  const found = cropMatches(normalized);
  const matches = (key: Crop) => found.includes(key);
  return {
    affirmative, found, matches,
    short: tight.some(matches),
    long: lower.test(normalized) || boundary.lower.test(normalized)
      || matches("head_to_mid_thigh") || matches("knee_up") || matches("full_body"),
  };
}

const eye = /\b(?:direct eye contact|(?:looks?|looking|gazes?|gazing|eyes|gaze|staring|glancing|stares?) (?:straight |directly )?(?:back )?(?:over (?:her |the )?shoulder )?(?:at|into|towards?) (?:the )?(?:viewer|lens|us|you)|(?:eyes|gaze) (?:meet|meets|meeting|locked on|fixed on|lock onto) (?:the )?viewer|meets? (?:the )?viewer['’]s (?:eyes|gaze))\b/i;
const averted = /\b(?:(?:look(?:s|ing)?|glanc(?:es|ing)|gaz(?:es|ing)|eyes|gaze) (?:turned |directed |fixed |cast )?(?:away|aside|down(?:ward)?|up(?:ward)?|sideways|off[- ]screen|into the distance|to (?:the )?(?:side|left|right)|past (?:the )?viewer)|averted (?:gaze|eyes)|(?:eyes|gaze) (?:fixed |focused )?on (?!the viewer)|(?:looking|gazing|glancing|looks|gazes) (?:directly )?at (?!the viewer|the lens|viewer|you|us)|(?:eyes|gaze) (?:averted|lowered)|sideways gaze)\b/i;
const mutual = /(?:смотр|гляд)\p{L}* (?:прямо )?друг на друга|встречаются взглядами|обменива\p{L}* взглядами|взаимный взгляд|\b(?:(?:look(?:s|ing)?|gaz(?:e|es|ing)|star(?:e|es|ing)|glanc(?:e|es|ing)) (?:directly )?(?:at|into) (?:each other|one another)|eyes meet|lock(?:s|ed|ing)? eyes(?! (?:directly )?with\b)|exchang(?:e|ing) glances|mutual eye contact)\b/iu;
const closed = /закры\p{L}* глаз|глаза закры|зажмур|eyes (?:gently )?(?:closed|shut)|closed eyes/iu;
// Resolve the target before testing for an implicit exchange ("their eyes meet").
// Only the evidence is normalized. Keep negators in place and the prompt verbatim.
const targetedContact = /\b(?:lock(?:s|ed|ing)? eyes (?:directly )?with|(?:eyes|gaze) (?:meets?|meeting)|(?:direct )?eye contact with) (?:(each other|one another)|(?:the |a )?(?:viewer|lens)|us|you|yours|your (?:eyes|gaze))\b/gi;

// Use the same signed evidence for the brief and the final positive. A denied
// direction can constrain a brief, but cannot prove a visible direction.
function gazeEvidence(text: string) {
  const normalized = text.replace(/\b(?:doesn|isn|don|won|shouldn|wouldn)['’]t\b/gi, "not")
    .replace(targetedContact, (_, reciprocal?: string) => reciprocal ? "mutual eye contact" : "direct eye contact")
    .replace(/\b(?:avoids?|avoiding)\b/gi, "avoid")
    .replace(/\b(?:and|but)\b|(?<!\p{L})и(?!\p{L})/giu, ",");
  const read = (part: string) => {
    const mutualGaze = mutual.test(part);
    return {
      contact: eye.test(part) || directRu.test(part),
      mutual: mutualGaze,
      away: !mutualGaze && (averted.test(part) || awayRu.test(part)),
      closed: closed.test(part),
      contactMention: /(?<!mutual )\beye contact\b/i.test(part),
    };
  };
  const parts = clauses(normalized, part => {
    const p = read(part);
    return p.contact || p.mutual || p.away || p.closed;
  }).map(({part,negative}) => ({...read(part),negative}));
  const has = (key: keyof ReturnType<typeof read>, negative = false) =>
    parts.some(p => p.negative === negative && p[key]);
  return {
    contact: has("contact"), mutual: has("mutual"), away: has("away"), shut: has("closed"),
    denyContact: has("contact",true) || has("contactMention",true),
    denyMutual: has("mutual",true), denyAway: has("away",true), denyClosed: has("closed",true),
  };
}

const directRu = /(?:взгляд|смотр\p{L}*|гляд\p{L}*) (?:прямо )?(?:на зрител|в камеру|в объектив)|зрительн\p{L}* контакт/iu;
const awayRu = /(?:взгляд|смотр\p{L}*|гляд\p{L}*) (?:в сторону|вдаль|вниз|вверх|на (?!зрител|камеру))/iu;

export function gazeWish(text: string): SceneDefaults["gaze"] {
  const g = gazeEvidence(text);
  if (g.shut) return "closed";
  if (g.mutual) return "mutual";
  if (g.contact) return "direct";
  if (g.away) return "away";
  if (g.denyContact) return "no-contact";
  if (g.denyMutual || g.denyAway || g.denyClosed) return "direct";
  return undefined;
}

const clothing = /\b(?:hold|grip|lift|tug|pull|gather|pinch|clutch|hitch|stretch|rais|draw)\w*\b (?:up |at |on |back )?(?:the |her |a |an )?(?!(?:arms?|hands?|head|chin|gaze)\b)(?:[\w-]+ ){0,3}\b(?:hem(?:line)?|skirt|dress|fabric|cloth|gown|blouse|lapel|shirt|sleeve)\b/i;
const prop = /\b(?:hold(?:s|ing)?|carr(?:ies|ying)|clutch(?:es|ing)?|grip(?:s|ping)?|hug(?:s|ging)?|cradl(?:es|ing)?) (?!hands\b|(?:her |the )?(?:viewer|gaze|head|breath|pose|arms?|hands?|chin|balance|shoulders?|back|body|torso|elbows?|wrists?)\b)|\b(?:in|from) (?:her |his |the )?(?:left |right |one |both )?hands?\b|\b(?:bow|bag|glass|cup|sword|violin|phone|book|flower) in her (?:left|right)\b/i;
const limbPosition = /\b(?:hands?|(?:fore)?arms?|elbows?|palms?|wrists?|fingers?|fingertips?) (?:are |is )?(?:naturally |lightly |loosely |gently )?(?:rest|hang|drap|relax|swing|bent|raised|cross|fold|clasp|spread|fall|trail|tuck|extend|lift|support|lean|touch|reach|lie|lies|laid|placed|press|flow|curve|out|off|below|behind|by|at|along|on|against|in|over|beside|across|around|free|loose|open|down|up|away|near|under|above|to)\w*\b/i;
const positionedLimb = /\b(?:resting|rests|leaning|leans|relaxed|loose|bent|folded|crossed|outstretched|raised|lowered|hanging|extended|swinging|open|clasped|supporting|lifting|raises|places|placing|touches|touching) (?:on |with )?(?:one |both |her |left |right ){0,3}(?:hands?|(?:fore)?arms?|elbows?|palms?|wrists?|fingers?)\b/i;

export interface SceneDefaults {
  crop?: Crop;
  gaze?: "mutual" | "direct" | "closed" | "away" | "no-contact" | "free";
  prop?: boolean;
  garment?: boolean;
  hidden?: boolean;
  wings?: boolean;
}

// Input already split by polarity. Use the same endpoints for both signs.
const briefOrder: Crop[] = ["waist_up","chest_up","head_and_shoulders","face_close_up","full_body","knee_up","head_to_mid_thigh"];
export function briefCrops(part: string) {
  const found = cropMatches(part.replace(/[\s–-]+/g, " "));
  return briefOrder.filter(key => found.includes(key) || (key === "face_close_up"
    ? /крупн\p{L}* (?:план|портрет)|только лицо/iu.test(part)
    : key === "full_body" ? /полный рост|полного роста/i.test(part) : endpoints[key].test(part)));
}

// Exceptions come from author input, never from the generated positive or intent.
export function wishes(text: string, yes: string, gaze: SceneDefaults["gaze"]): SceneDefaults {
  const result: SceneDefaults = {};
  const [crop] = briefCrops(yes);
  if (crop) result.crop = crop;
  if (/крыл|\bwings?\b/i.test(yes)) result.wings = true;
  if (gaze) result.gaze = gaze;
  else if (/профил|со спины|вид сзади|side profile|strict profile|rear view|back view/i.test(yes)) result.gaze = "free";
  if (/рук\p{L}* (?:за кадром|вне кадра)|рук не видно|hands out of (?:the )?frame/iu.test(text)) result.hidden = true;
  if (clothing.test(yes) || /(?:держ|тян|поднима|приподн|подтяг|натяг|сжима)\p{L}* [^,.]{0,30}(?:подол|плать|ткан|юбк|рукав)/iu.test(yes)) result.garment = true;
  if (!result.garment && (prop.test(yes) || /в (?:правой |левой |одной )?рук(?:ах|е)|держит (?!рук|осанк|голов)|нес[её]т |играет на |пь[её]т |читает |пишет |рисует |plays? (?:the )?|playing (?:the )?|drinking |reading |writing |painting with /iu.test(yes))) result.prop = true;
  if (/пустые руки|руки пусты|без предметов|empty hands|empty-handed/i.test(text)) result.prop = false;
  return result;
}

/** Visible evidence only. No brief, intent, or policy enters the reader. */
export function visualEvidence(text: string) {
  const fabric = clothing.test(text);
  return {
    crop: cropEvidence(text),
    gaze: gazeEvidence(text),
    fabric,
    held: prop.test(fabric ? text.replace(clothing, "") : text),
    positioned: limbPosition.test(text) || positionedLimb.test(text),
    wingLight: /\b(?:light|glow|lighting|rays?) (?:coming |spilling |shining )?from (?:the )?wings\b/i.test(text),
  };
}
