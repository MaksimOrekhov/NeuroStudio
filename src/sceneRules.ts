import { AUTO, COMPOSITION_FIELDS, fieldChoice, type Composition, type CompositionField, type Resolved, type ResolvedSettings } from "./composition.ts";
import type { CollectionFormat } from "./collectionFormat.ts";
import { parseBrief, excludedEndpoints, type Ban, sizes, extraKeys, featureKeys, type Cue, type Extra, type Feature, type Requirements, type Scope } from "./sceneLanguage.ts";
import { isCrop, type SceneDefaults } from "./sceneDefaults.ts";
import { validIntent, type Intent } from "./sceneIntent.ts";

// Priorities apply within one trait. Intent can add detail, never grant an exception.
export const priority = { default: 0, intent: 1, format: 2, "global.brief": 3, "global.field": 4,
  "scene.brief": 5, "scene.field": 6, saved: 7, contract: 8 } as const;
type Source = keyof typeof priority;
type State = "unspecified" | "required" | "forbidden" | "ambiguous" | "allowed";
export type Trait = CompositionField | keyof SceneDefaults | "cast" | "format" | "order" | "expression" | "wardrobe"
  | "age" | "adult" | "figure" | "proportions" | "anatomy" | "service" | "intent" | "positive" | "negative"
  | `cue.${Ban}` | `feature.${Feature}` | `extra.${Extra}`;
export type Decision = { source: Source; priority: number; state: State; value?: string | boolean };
type Decisions = Partial<Record<Trait, Decision>>;

export interface FrameRules {
  readonly frame: number;
  readonly format?: CollectionFormat;
  readonly composition: ResolvedSettings;
  readonly decisions: Decisions;
  readonly origin: "request" | "saved";
  readonly conflict?: Trait;
  /** Flat v1–v4 projection, also used as the persisted sidecar. */
  readonly contract: Requirements;
}

export interface ScenePlan {
  readonly frames: FrameRules[];
  readonly resolved: Resolved;
  readonly contract: Requirements;
  /** Shared author cues for filtering suggestions, never part of the wire contract. */
  readonly guidance: Requirements;
  readonly format?: CollectionFormat;
}

const unique = <T>(values: T[]) => [...new Set(values)];
function decision(source: Source, value?: Decision["value"], state: State = value === undefined ? "unspecified" : "required"): Decision {
  return { source, priority: priority[source], state, value };
}

// Keep the wire contract stable. A local change replaces only the corresponding family.
function merge(base: Requirements, local: Scope): Requirements {
  const own = local.rules;
  const resize = !!local.defaults?.crop || own.required.some(k => sizes.includes(k));
  const recast = own.castSpecified;
  const localGaze = !local.defaults && local.gaze;
  const keep = (k: Cue) => !(k === "away" && localGaze)
    && !(k === "unsmiling" && own.required.includes("smiles"))
    && !(k === "smiles" && own.required.includes("unsmiling"))
    && !(resize && sizes.includes(k)) && !own.forbidden?.includes(k)
    && !(recast && !own.together && !["profile","unsmiling","smiles","throne","away",...sizes].includes(k));
  return { ...base,
    customBust: base.customBust || own.customBust,
    customProportions: base.customProportions || own.customProportions,
    extras: unique([...(base.extras ?? []), ...(own.extras ?? [])]),
    together: recast ? own.together : base.together,
    separate: recast ? own.separate : base.separate,
    castSpecified: recast || base.castSpecified, roles: recast ? own.roles : base.roles,
    required: unique([...base.required.filter(keep), ...own.required]),
    forbidden: unique([...(base.forbidden ?? []).filter(k => !own.required.some(c => c === k)), ...own.forbidden ?? []]),
    allowed: unique([...base.allowed.filter(k => !local.mentioned.includes(k)), ...own.allowed]),
    conflict: base.conflict || own.conflict };
}

function combine({ shared, scenes }: ReturnType<typeof parseBrief>): Requirements {
  const local: Record<number, Requirements> = {};
  for (const [key,scope] of Object.entries(scenes)) local[+key] = merge(shared.rules,scope);
  return Object.keys(local).length ? { ...shared.rules, scenes: local } : shared.rules;
}

// Resolve the signed constraint before projecting it into the prompt, catalog and wire data.
// Do not choose a replacement endpoint when a higher-priority exclusion wins.
function resolveCrop(rule: Requirements, base: Scope, local: Scope | undefined, decisions: Decisions,
  composition: ResolvedSettings, d: SceneDefaults) {
  const field = decisions.framing!;
  const framing = composition.framing;
  if (framing && isCrop(framing) && field.priority > decisions.crop!.priority) {
    d.crop = framing;
    decisions.crop = field;
  } else if (d.crop && (!framing || decisions.crop!.priority > field.priority)) {
    composition.framing = d.crop;
  }

  const endpoint = d.crop;
  const target = decisions.crop!;
  const bans = rule.forbidden ?? [];
  const retained: Ban[] = [];
  const endpoints = new Set<string>();
  let denialSource: Source = "global.brief";
  for (const key of bans) {
    const source = local?.rules.forbidden?.includes(key) ? "scene.brief" : "global.brief";
    const blocked = excludedEndpoints(key);
    if (endpoint && blocked.includes(endpoint)) {
      if (target.priority > priority[source]) continue;
      if (target.priority < priority[source]) {
        delete d.crop;
        if (composition.framing === endpoint) delete composition.framing;
      }
    }
    if (priority[source] > priority[denialSource]) denialSource = source;
    decisions[`cue.${key}`] = decision(source,key,"forbidden");
    retained.push(key);
    for (const crop of blocked) endpoints.add(crop);
  }
  const excluded = [...endpoints];
  if (!d.crop && excluded.length) {
    composition.excludedCrops = excluded;
    decisions.crop = decision(denialSource,excluded.join("+"),"forbidden");
    if (!composition.framing) decisions.framing = decisions.crop;
  }
  const ambiguous = local?.cropConflict ? "scene.brief" : base.cropConflict ? "global.brief" : undefined;
  if (ambiguous && priority[ambiguous] >= target.priority)
    decisions.crop = decision(ambiguous,undefined,"ambiguous");
  const conflict = !!(base.conflict || local?.conflict || decisions.crop?.state === "ambiguous");
  const cleared = endpoint && !d.crop;
  if (retained.length === bans.length && !cleared && conflict === rule.conflict) return rule;
  return { ...rule, conflict, forbidden:retained,
    required: cleared ? rule.required.filter(k => !sizes.includes(k)) : rule.required };
}

function resolveView(frame: number, base: Scope, local: Scope | undefined, decisions: Decisions, fields?: Composition) {
  const composition: ResolvedSettings = {};
  const d: SceneDefaults = { ...base.defaults, ...local?.defaults };
  for (const key of COMPOSITION_FIELDS) {
    const {value, source} = fieldChoice(fields,frame-1,key);
    if (value !== AUTO) composition[key] = value;
    const absent = value === AUTO && source === "global.field" && fields?.global?.[key] === undefined;
    decisions[key] = absent ? decision("default") : decision(source,value,value === AUTO ? "unspecified" : "required");
  }
  for (const key of ["crop","gaze","hidden","garment","prop","wings"] as const) {
    const value = d[key];
    const source = local?.defaults?.[key] !== undefined ? "scene.brief" : value !== undefined ? "global.brief" : "default";
    decisions[key] = decision(source, value, value === false || value === "no-contact" ? "forbidden"
      : value === true || value === "free" ? "allowed" : undefined);
  }

  if (!d.gaze && (composition.orientation?.endsWith("side_profile") || composition.orientation === "direct_rear_view")) {
    d.gaze = "free";
    decisions.gaze = decision(decisions.orientation!.source,"free","allowed");
  }

  return { composition, defaults:d };
}

function resolveFrame(frame: number, base: Scope, local: Scope | undefined, rule: Requirements,
  fields?: Composition, format?: CollectionFormat): { scene: FrameRules; rule: Requirements } {
  const decisions: Decisions = {};
  const { composition, defaults:d } = resolveView(frame,base,local,decisions,fields);
  rule = resolveCrop(rule,base,local,decisions,composition,d);
  const contract = project(rule,frame,4,d);
  const own = local?.rules;
  const from = (here?: boolean, shared?: boolean): Source => here ? "scene.brief" : shared ? "global.brief" : "default";
  const cast = from(own?.castSpecified,base.rules.castSpecified);
  decisions.cast = decision(cast,rule.together ? "pair" : "single");
  decisions.format = decision(format ? "format" : "default",format);
  decisions.order = decision(from(own?.separate,base.rules.separate || base.rules.continuous),
    rule.alternating ? "alternating" : rule.separate ? "separate" : rule.continuous ? "continuous" : undefined);
  decisions.wardrobe = decision(cast,rule.roles.length ? "assigned" : undefined);
  decisions.figure = decision(from(own?.customBust,base.rules.customBust),rule.customBust ? "custom" : "standard",rule.customBust ? "allowed" : "required");
  decisions.proportions = decision(from(own?.customProportions,base.rules.customProportions),rule.customProportions ? "custom" : "natural",rule.customProportions ? "allowed" : "required");
  decisions.adult = decision("contract","adult woman");
  decisions.age = decision("contract","21+");
  decisions.service = decision("contract","service words","forbidden");
  decisions.anatomy = decision("contract","negation","forbidden");
  decisions.negative = decision("contract","anima-034e");
  decisions.positive = decision("contract","verbatim");
  decisions.intent = decision("contract","valid");
  for (const k of contract.required) {
    const origin = from(own?.required.includes(k),true);
    decisions[`cue.${k}`] = decision(origin,k,rule.forbidden?.includes(k) ? "ambiguous" : "required");
  }
  for (const k of extraKeys) decisions[`extra.${k}`] = decision(from(own?.extras?.includes(k),base.rules.extras?.includes(k)),k,
    rule.extras?.includes(k) ? "allowed" : "forbidden");
  for (const k of featureKeys) decisions[`feature.${k}`] = decision(from(local?.mentioned.includes(k),base.mentioned.includes(k)),k,
    rule.allowed.includes(k) ? "allowed" : "forbidden");

  const ambiguity = local?.conflict ?? base.conflict;
  const conflict: Trait | undefined = ambiguity ? (ambiguity === "cast" ? "cast" : `feature.${ambiguity}`)
    : decisions.crop?.state === "ambiguous" ? "crop" : undefined;
  if (conflict && ambiguity) decisions[conflict] = decision(local?.conflict ? "scene.brief" : "global.brief",undefined,"ambiguous");
  decisions.expression = decisions["cue.smiles"] ?? decisions["cue.unsmiling"] ?? decision("default");

  return { scene:{ frame, format, composition, decisions, contract, conflict, origin:"request" }, rule };
}

// Preserve the distinction between an actual numbered brief and a form-only override.
// Introducing a wire override must not enable cast inference from intent on replay.
function projectScopes(shared: Requirements, source: Requirements, rows: {scene: FrameRules; rule: Requirements}[]): Requirements {
  if (!rows.length) return source;
  const local = {...source.scenes};
  if (!source.scenes) {
    const first = rows[0].rule;
    if (rows.every(({rule}) => rule.conflict === first.conflict &&
      rule.forbidden?.join() === first.forbidden?.join() && rule.required.join() === first.required.join())) return first;
    for (const {scene,rule} of rows) {
      scene.contract.castSpecified = true;
      local[scene.frame] = {...rule,castSpecified:true};
    }
  } else {
    for (const {scene,rule} of rows) if (rule !== shared) local[scene.frame] = rule;
  }
  return {...source, scenes:local};
}

export interface SceneInput { count: number; composition?: Composition; collectionFormat?: CollectionFormat }
export function compileScenes(brief: string, input: SceneInput): ScenePlan {
  const parsed = parseBrief(brief);
  const source = combine(parsed);
  const rows = Array.from({length:input.count},(_,i) => resolveFrame(i+1,parsed.shared,parsed.scenes[i+1],
    source.scenes?.[i+1] ?? parsed.shared.rules,input.composition,input.collectionFormat));
  const contract = projectScopes(parsed.shared.rules,source,rows);
  const frames = rows.map(r => r.scene);
  const guidance = parsed.shared.excludeViewer
    ? { ...contract, required:unique<Cue>([...contract.required,"away"]) } : contract;
  return { frames, resolved:frames.map(f => f.composition), format:input.collectionFormat, guidance,
    contract: { ...contract, version:4, defaults:frames.map(f => f.contract.sceneDefault!) } };
}

export function requirements(brief: string, automatic?: SceneInput): Requirements {
  return automatic ? compileScenes(brief,automatic).contract : combine(parseBrief(brief,false));
}

// A precise endpoint replaces the generic size cue. Use the same projection on replay.
function project(rule: Requirements, frame: number, version: Requirements["version"], d?: SceneDefaults): Requirements {
  const { scenes, defaults, ...flat } = rule;
  const contract = { ...flat, version, sourceFrame:frame };
  if (version === 4) {
    contract.sceneDefault = d;
    if (d?.crop) contract.required = rule.required.filter(k => !sizes.includes(k));
  }
  return contract;
}

export function savedFrame(r: Requirements, frame: number): FrameRules {
  const contract = project(r.scenes?.[frame] ?? r,frame,r.version,r.defaults?.[frame-1] ?? r.sceneDefault);
  if (r.relaxedDefaults) contract.relaxedDefaults = true;
  return { frame, composition:{}, decisions:{}, contract, origin:"saved" };
}

function withIntent(base: Requirements, frame: number, hasLocal: boolean, intent: Intent, frames?: { intent?: Intent }[]): Requirements {
  const result = {...base};
  result.anchors = intent.cast.map(x => x.trim().toLowerCase());
  if (base.alternating || intent.alternating) {
    result.neighbors = [frames?.[frame-2], frames?.[frame]].flatMap(f =>
      validIntent(f?.intent) ? f.intent.cast.map(x => x.trim().toLowerCase()) : []);
  }
  if (hasLocal && !base.castSpecified) result.together = intent.cast.length === 2;
  const crop = result.sceneDefault?.crop;
  if (crop && intent.shot !== "free") {
    const expected = crop === "full_body" ? "full" : crop === "waist_up" ? "waist" :
      ["face_close_up","head_and_shoulders","chest_up"].includes(crop) ? "portrait" : "free";
    if (expected !== intent.shot) result.conflict = true;
  } else if (intent.shot !== "free" && base.forbidden?.includes(intent.shot)) {
    result.conflict = true;
  } else if (intent.shot !== "free") {
    if (base.required.some(k => sizes.includes(k) && k !== intent.shot)) result.conflict = true;
    result.required = unique([...base.required, intent.shot]);
  }
  if (intent.expression === "neutral") result.required = unique([...result.required, "unsmiling"]);
  if (intent.expression === "smiling") result.required = unique([...result.required, "smiles"]);
  if (result.required.includes("smiles") && result.required.includes("unsmiling")) result.conflict = true;
  if (intent.excludeFull) {
    if (crop === "full_body" || result.required.includes("full")) result.conflict = true;
    else result.forbidden = unique<Ban>([...(base.forbidden ?? []), "full"]);
  }
  if (intent.longNeck && !base.allowed.includes("neck")) result.conflict = true;
  if (!intent.longNeck) result.allowed = base.allowed.filter(k => k !== "neck");
  return result;
}

export function bindIntent(scene: FrameRules, intent: Intent | undefined, frames?: { intent?: Intent }[], hasLocal = false): FrameRules {
  if (!intent) return scene;
  const contract = withIntent(scene.contract,scene.frame,hasLocal,intent,frames);
  const decisions = {...scene.decisions};
  for (const key of contract.required) {
    if (!scene.contract.required.includes(key)) decisions[`cue.${key}`] = decision("intent",key);
  }
  if (intent.excludeFull && contract.forbidden?.includes("full")) decisions["cue.full"] ??= decision("intent","full","forbidden");
  if (contract.together !== scene.contract.together) decisions.cast = decision("intent","pair");
  if (intent.alternating && !scene.contract.alternating) decisions.order = decision("intent","alternating");
  if (intent.expression && intent.expression !== "free" && decisions.expression?.state === "unspecified")
    decisions.expression = decision("intent",intent.expression);
  if (!intent.longNeck && scene.contract.allowed.includes("neck"))
    decisions["feature.neck"] = decision("intent","neck","forbidden");
  const conflict = scene.conflict ?? (contract.conflict ? "intent" : undefined);
  if (conflict === "intent") decisions.intent = decision("intent","inconsistent","ambiguous");
  return { ...scene, contract, decisions, conflict };
}

export function sceneRules(r: Requirements, frame: number, intent?: Intent, frames?: { intent?: Intent }[]): Requirements {
  return bindIntent(savedFrame(r,frame), intent, frames, !!r.scenes).contract;
}
