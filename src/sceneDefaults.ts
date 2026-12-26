import { clauses } from "./sceneIntent.ts";
import { resolveComposition, type Composition } from "./composition.ts";

const crops = {
  face_close_up: /\b(?:close[- ]?up|head[- ]?shot|tight portrait|face only)\b/i,
  head_and_shoulders: /\bhead[ -]and[ -]shoulders\b/i,
  chest_up: /\b(?:chest|bust)[ -](?:up|shot|portrait)|\b(?:from (?:the |her )?chest up|to (?:the |her )?chest level)\b/i,
  waist_up: /\b(?:waist[- ]up|from (?:the |her )?waist up|(?:cropped|cut off|framed|crop) at (?:the |her )?waist|head to (?:the |her )?waist)\b/i,
  head_to_mid_thigh: /\b(?:(?:to|through|at)[ -](?:(?:the|her)[ -])?(?:(?:mid|upper)[ -])?thighs?|(?:mid[- ])?thigh[- ]up|mid[- ]thigh (?:crop|view|shot|composition))\b/i,
  knee_up: /\b(?:knee[s]?[- ]up|to (?:the |her )?knees?)\b/i,
  full_body: /\b(?:full[- ](?:body|length|figure)(?! (?:dress|skirt|gown|coat|mirror)\b)|head[- ]to[- ](?:toes?|foot|feet)|head to (?:her )?(?:feet|toes))\b/i,
};
type Crop = keyof typeof crops;
const tight: Crop[] = ["face_close_up","head_and_shoulders","chest_up","waist_up"];
const lower = /\b(?:lower abdomen|lower belly|(?:to|through|at) (?:her |the )?(?:upper )?hips|hips?[- ]up|(?:upper )?hips (?:visible|in (?:the )?frame)|three[- ]quarter length)\b/i;
const eye = /\b(?:direct eye contact|(?:looks?|looking|gazes?|gazing|eyes|gaze|staring|glancing|stares?) (?:straight |directly )?(?:back )?(?:over (?:her |the )?shoulder )?(?:at|into|towards?) (?:the )?(?:viewer|lens|us|you)|(?:eyes|gaze) (?:meet|meets|meeting|locked on|fixed on|lock onto) (?:the )?viewer|meets? (?:the )?viewer['’]s (?:eyes|gaze))\b/i;
const averted = /\b(?:(?:look(?:s|ing)?|glanc(?:es|ing)|gaz(?:es|ing)|eyes|gaze) (?:turned |directed |fixed |cast )?(?:away|aside|down(?:ward)?|up(?:ward)?|sideways|off[- ]screen|into the distance|to (?:the )?(?:side|left|right)|past (?:the )?viewer)|averted (?:gaze|eyes)|(?:eyes|gaze) (?:fixed |focused )?on (?!the viewer)|(?:looking|gazing|glancing|looks|gazes) (?:directly )?at (?!the viewer|the lens|viewer|you|us)|(?:eyes|gaze) (?:averted|lowered)|sideways gaze)\b/i;
const closed = /закры\p{L}* глаз|глаза закры|зажмур|eyes (?:gently )?(?:closed|shut)|closed eyes/iu;
// Use the same signed evidence for the brief and the final positive. A denied
// direction can constrain a brief, but cannot prove a visible direction.
function gazeEvidence(text: string) {
  const normalized = text.replace(/\b(?:doesn|isn|don|won|shouldn|wouldn)['’]t\b/gi, "not")
    .replace(/\b(?:avoids?|avoiding)\b/gi, "avoid")
    .replace(/\b(?:and|but)\b|(?<!\p{L})и(?!\p{L})/giu, ",");
  const parts = clauses(normalized, part => eye.test(part) || averted.test(part) || closed.test(part) || directRu.test(part) || awayRu.test(part));
  const yes = parts.filter(c => !c.negative).map(c => c.part).join(". ");
  const no = parts.filter(c => c.negative).map(c => c.part).join(". ");
  return {
    contact: eye.test(yes) || directRu.test(yes),
    away: averted.test(yes) || awayRu.test(yes),
    shut: closed.test(yes),
    denyContact: eye.test(no) || directRu.test(no) || /\beye contact\b/i.test(no),
    denyAway: averted.test(no) || awayRu.test(no),
    denyClosed: closed.test(no),
  };
}

const directRu = /(?:взгляд|смотр\p{L}*|гляд\p{L}*) (?:прямо )?(?:на зрител|в камеру|в объектив)|зрительн\p{L}* контакт/iu;
const awayRu = /(?:взгляд|смотр\p{L}*|гляд\p{L}*) (?:в сторону|вдаль|вниз|вверх|на (?!зрител|камеру))/iu;

export function gazeWish(text: string): SceneDefaults["gaze"] {
  const g = gazeEvidence(text);
  if (g.shut) return "closed";
  if (g.contact) return "direct";
  if (g.away) return "away";
  if (g.denyContact) return "no-contact";
  if (g.denyAway || g.denyClosed) return "direct";
  return undefined;
}

const clothing = /\b(?:hold|grip|lift|tug|pull|gather|pinch|clutch|hitch|stretch|rais|draw)\w*\b (?:up |at |on |back )?(?:the |her |a |an )?(?!(?:arms?|hands?|head|chin|gaze)\b)(?:[\w-]+ ){0,3}\b(?:hem(?:line)?|skirt|dress|fabric|cloth|gown|blouse|lapel|shirt|sleeve)\b/i;
const prop = /\b(?:hold(?:s|ing)?|carr(?:ies|ying)|clutch(?:es|ing)?|grip(?:s|ping)?|hug(?:s|ging)?|cradl(?:es|ing)?) (?!hands\b|(?:her |the )?(?:viewer|gaze|head|breath|pose|arms?|hands?|chin|balance|shoulders?|back|body|torso|elbows?|wrists?)\b)|\b(?:in|from) (?:her |his |the )?(?:left |right |one |both )?hands?\b|\b(?:bow|bag|glass|cup|sword|violin|phone|book|flower) in her (?:left|right)\b/i;
const limbPosition = /\b(?:hands?|(?:fore)?arms?|elbows?|palms?|wrists?|fingers?|fingertips?) (?:are |is )?(?:naturally |lightly |loosely |gently )?(?:rest|hang|drap|relax|swing|bent|raised|cross|fold|clasp|spread|fall|trail|tuck|extend|lift|support|lean|touch|reach|lie|lies|laid|placed|press|flow|curve|out|off|below|behind|by|at|along|on|against|in|over|beside|across|around|free|loose|open|down|up|away|near|under|above|to)\w*\b/i;
const positionedLimb = /\b(?:resting|rests|leaning|leans|relaxed|loose|bent|folded|crossed|outstretched|raised|lowered|hanging|extended|swinging|open|clasped|supporting|lifting|raises|places|placing|touches|touching) (?:on |with )?(?:one |both |her |left |right ){0,3}(?:hands?|(?:fore)?arms?|elbows?|palms?|wrists?|fingers?)\b/i;

export interface SceneDefaults {
  crop?: Crop;
  gaze?: "direct" | "closed" | "away" | "no-contact" | "free";
  prop?: boolean;
  garment?: boolean;
  hidden?: boolean;
  wings?: boolean;
}

// Exceptions come from author input, never from the generated positive or intent.
export function wishes(text: string, yes: string, gaze: SceneDefaults["gaze"]): SceneDefaults {
  const result: SceneDefaults = {};
  if (/по пояс|до талии|waist[- ]up/i.test(yes)) result.crop = "waist_up";
  else if (/по грудь|до груди|chest[- ]up|bust portrait/i.test(yes)) result.crop = "chest_up";
  else if (/по плечи|head[ -]and[ -]shoulders/i.test(yes)) result.crop = "head_and_shoulders";
  else if (/крупн\p{L}* (?:план|портрет)|только лицо|close[- ]?up|headshot|tight portrait/iu.test(yes)) result.crop = "face_close_up";
  else if (/полный рост|full[- ](?:body|length)/i.test(yes)) result.crop = "full_body";
  if (/крыл|\bwings?\b/i.test(yes)) result.wings = true;
  if (gaze) result.gaze = gaze;
  else if (/профил|со спины|вид сзади|side profile|strict profile|rear view|back view/i.test(yes)) result.gaze = "free";
  if (/рук\p{L}* (?:за кадром|вне кадра)|рук не видно|hands out of (?:the )?frame/iu.test(text)) result.hidden = true;
  if (clothing.test(yes) || /(?:держ|тян|поднима|приподн|подтяг|натяг|сжима)\p{L}* [^,.]{0,30}(?:подол|плать|ткан|юбк|рукав)/iu.test(yes)) result.garment = true;
  if (!result.garment && (prop.test(yes) || /в (?:правой |левой |одной )?рук(?:ах|е)|держит (?!рук|осанк|голов)|нес[её]т |играет на |пь[её]т |читает |пишет |рисует |plays? (?:the )?|playing (?:the )?|drinking |reading |writing |painting with /iu.test(yes))) result.prop = true;
  if (/пустые руки|руки пусты|без предметов|empty hands|empty-handed/i.test(text)) result.prop = false;
  return result;
}

export function resolveDefaults(base: SceneDefaults, local: Record<number, SceneDefaults>, composition: Composition | undefined, count: number) {
  return resolveComposition(composition, count).map(({framing,orientation}, i) => {
    const d = {...base, ...local[i+1]};
    if (framing && Object.hasOwn(crops, framing)) d.crop = framing as Crop;
    if (orientation && /side_profile|direct_rear_view/.test(orientation)) d.gaze ??= "free";
    return d;
  });
}

export function sceneViolations(text: string, d: SceneDefaults) {
  const errors: string[] = [];
  const short = tight.some(k => crops[k].test(text));
  const long = lower.test(text) || crops.head_to_mid_thigh.test(text) || crops.knee_up.test(text) || crops.full_body.test(text);
  const wrongCrop = d.crop ? !crops[d.crop].test(text) || short !== tight.includes(d.crop) : !long || short;
  if (wrongCrop || (short && long))
    errors.push(d.crop ? "respect requested crop: " + d.crop : "show lower abdomen or lower, avoid tight crops");
  const g = gazeEvidence(text);
  if ((!d.gaze || d.gaze === "direct") && (!g.contact || g.away || g.shut || g.denyContact))
    errors.push("give direct eye contact without contradictory gaze");
  if ((d.gaze === "closed" && (!g.shut || g.contact || g.denyClosed)) ||
      (d.gaze === "away" && (g.contact || !g.away || g.shut)) ||
      (d.gaze === "no-contact" && (g.contact || !(g.away || g.shut || g.denyContact))))
    errors.push("respect requested gaze");
  const fabric = clothing.test(text);
  const held = prop.test(text.replace(clothing, ""));
  if (!d.garment && fabric) errors.push("avoid manipulating clothing");
  if (!d.prop && held) errors.push("leave hands empty, move props into the setting");
  if (!d.hidden && (!short || crops.waist_up.test(text)) && !limbPosition.test(text) && !positionedLimb.test(text) && !held && !fabric)
    errors.push("describe a natural arm or hand position");
  if (!d.wings && /\b(?:light|glow|lighting|rays?) (?:coming |spilling |shining )?from (?:the )?wings\b/i.test(text))
    errors.push("describe the light source literally, e.g. light spilling between backstage curtains");
  return errors;
}
