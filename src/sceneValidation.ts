import type { Intent } from "./sceneIntent.ts";
import { identities, readPositive, readUnversioned, type Positive, type Requirements } from "./sceneLanguage.ts";
import { tight, type SceneDefaults } from "./sceneDefaults.ts";
import type { FrameRules, Trait } from "./sceneRules.ts";

// Diagnostic values are categories/counts. Never echo a brief, a positive or a cast anchor.
export function diagnostic(scene: FrameRules, trait: Trait, expected: string, observed: string, reason: string) {
  const source = scene.decisions[trait]?.source ?? (scene.origin === "saved" ? "saved" : "default");
  return `${reason} [frame=${scene.frame} trait=${trait} source=${source} expected=${expected} observed=${observed}]`;
}

type Report = (trait: Trait, expected: string, observed: string, reason: string) => void;

function checkVisual({crop, gaze:g, fabric, held, positioned, wingLight}: NonNullable<Positive["visual"]>, d: SceneDefaults, fail: Report) {
  const { short, long, found, matches } = crop;
  const wrong = d.crop ? !matches(d.crop) || short !== tight.includes(d.crop) || found.length > 1 : !long || short;
  if (wrong || (short && long)) {
    const actual = found.join("+") || (long ? "lower" : "unknown");
    const report = (reason:string) => fail("crop",d.crop ?? "lower",actual,reason);
    if (d.crop === "full_body") report("respect brief: full");
    if (d.crop === "waist_up") report("respect brief: waist");
    report(d.crop ? "respect requested crop: " + d.crop : "show lower abdomen or lower, avoid tight crops");
  }
  const direct = !d.gaze || d.gaze === "direct";
  if ((direct && (!g.contact || g.mutual || g.away || g.shut || g.denyContact)) ||
      (d.gaze === "mutual" && (!g.mutual || g.denyMutual || g.contact || g.shut || g.away)) ||
      (d.gaze === "closed" && (!g.shut || g.contact || g.mutual || g.denyClosed)) ||
      (d.gaze === "away" && (g.contact || !g.away || g.shut)) ||
      (d.gaze === "no-contact" && (g.contact || !(g.away || g.mutual || g.shut || g.denyContact)))) {
    const actual = Object.keys(g).filter(k => g[k as keyof typeof g]).join("+") || "unknown";
    fail("gaze",d.gaze ?? "direct",actual,direct ? "give direct eye contact without contradictory gaze" : "respect requested gaze");
  }
  if (!d.garment && fabric) fail("garment","untouched","held","avoid manipulating clothing");
  if (!d.prop && held) fail("prop","empty","held","leave hands empty, move props into the setting");
  if (!d.hidden && (!short || matches("waist_up")) && !positioned && !held && !fabric)
    fail("hidden","position","unknown","describe a natural arm or hand position");
  if (!d.wings && wingLight)
    fail("wings","literal","wing-light","describe the light source literally, e.g. light spilling between backstage curtains");
}

function checkFigure(p: Positive, r: Requirements, fail: Report) {
  if (r.version === 2 && p.amplified) fail("figure","standard","modifier","omit voluptuous without substituting size boosters");
  if (r.version >= 3) {
    for (const k of p.extras) if (!r.extras?.includes(k))
      fail(`extra.${k}`,"absent","present","omit unrequested figure modifier: " + k);
    if (!r.customBust && !p.figure) fail("figure","standard","missing-or-duplicate",'must contain "large breasts" exactly once');
    if (!r.customProportions && !p.proportional) fail("proportions","natural","missing",'must contain "natural proportions"');
  } else if (!p.legacyFigure) fail("figure","legacy","missing-or-duplicate",'must contain "huge breast" exactly once');
  if (p.anatomyNegated) fail("anatomy","affirmative","negated","omit anatomical negations");
  for (const k of p.features) if (!r.allowed.includes(k))
    fail(`feature.${k}`,"absent","present","unrequested feature: " + k);
}

function checkCast(p: Positive, r: Requirements, fail: Report) {
  const count = r.together ? 2 : 1;
  if (r.neighbors?.some(p.contains)) fail("order","distinct","adjacent","adjacent identity in alternating shot");
  if (r.anchors && (r.anchors.length !== count || !r.anchors.every(p.contains)))
    fail("intent","cast-anchors","missing-or-inconsistent","cast evidence missing from positive");
  if (!p.adults) fail("adult","adult","missing",'must say "adult woman"');
  if (p.ageCount < count || p.invalidAge)
    fail("age",count+"-adult",p.invalidAge ? "invalid" : String(p.ageCount),"state an adult age (21+) for each heroine as N years old");
  if (p.crowd) fail("cast",String(count),"crowd","unexpected cast");
  if (r.together && (p.adults !== 2 || p.solo))
    fail("cast","pair",p.solo ? "solo" : String(p.adults),"show both adult women together without single-subject tags");
  if (!r.together && p.two) fail("cast","single","pair","show one heroine per frame");
  for (const role of r.roles) {
    if ((r.alternating || r.separate) && p.present.has(role.identity) && !p.present.has(role.color))
      fail("wardrobe","assigned","missing","keep wardrobe in separate shots");
    if (r.together && !p.matchesRole(role))
      fail("wardrobe","assigned","mismatch","keep " + role.identity + " in " + role.color + " in her own description");
  }
}

/** Pure comparison. Both validation and graph inspection use this policy. */
export function checkFrame(scene: FrameRules, p: Positive): string[] {
  const r = scene.contract;
  const errors: string[] = [];
  const fail: Report = (trait, expected, observed, reason) => {
    // Default staging and literal cast anchors are guidance for the director.
    if (r.relaxedDefaults) {
      if (trait === "intent" && expected === "cast-anchors") return;
      if (trait === "cast" && !r.castSpecified && !r.together && !r.separate && !r.alternating) return;
      if (trait === "crop" || trait === "gaze" || trait === "hidden" ||
          trait === "garment" || trait === "prop" || trait === "wings") {
        const source = scene.decisions[trait]?.source;
        const defaults = r.sceneDefault ?? r.defaults?.[0];
        if (source === "default" || (!source && defaults?.[trait] === undefined)) return;
      }
    }
    errors.push(diagnostic(scene,trait,expected,observed,reason));
  };
  if (r.conflict) fail(scene.conflict ?? "intent","consistent","conflict","conflicting scene requirements");
  for (const k of r.forbidden ?? []) if (p.present.has(k))
    fail(`cue.${k}`,"absent","present","forbidden shot: " + k);
  if (p.visual) checkVisual(p.visual,r.sceneDefault ?? r.defaults?.[0] ?? {},fail);
  checkFigure(p,r,fail);
  checkCast(p,r,fail);
  if (p.excluded) fail("service","absent","present","remove branding, excluded words or planner terminology");
  for (const k of r.required) {
    if (!p.present.has(k) || p.conflicts.has(k))
      fail(`cue.${k}`,k,p.conflicts.has(k) ? "opposite" : "missing","respect brief: " + k);
  }
  return errors;
}

export function violations(text: string, contract: Requirements): string[] {
  return checkFrame({frame:contract.sourceFrame ?? 1, composition:{}, decisions:{}, contract, origin:"saved"}, readPositive(text,contract.version));
}

export interface CheckedScene { scene: FrameRules; positive: Positive; intent?: Intent }

function identityErrors(rows: CheckedScene[], r: Requirements, generation: boolean): string[] {
  if (r.together || r.separate || r.alternating) return [];
  const anchors = new Set<string>();
  for (const {scene,intent} of rows) {
    const override = r.scenes?.[scene.frame];
    if (!intent || override?.together) continue;
    if (generation && intent.cast.length > 1 && !r.castSpecified && !override?.castSpecified) continue;
    if (intent.cast.length > 1) return [diagnostic(scene,"cast","single","pair","unexpected cast evidence for one heroine")];
    if (override?.separate) continue;
    const key = intent.cast[0].trim().toLowerCase();
    if (r.continuous || scene.format === "same-heroine" || scene.format === "transformation") {
      if (anchors.size && !anchors.has(key))
        return [diagnostic(scene,r.continuous ? "order" : "format","stable","changed","keep the same identity across frames (stable cast anchor)")];
    } else if (scene.format === "thematic" && anchors.has(key)) {
      return [diagnostic(scene,"format","distinct","repeated","give each thematic frame a distinct identity and cast anchor")];
    }
    anchors.add(key);
  }
  return [];
}

export function checkSeries(rows: CheckedScene[], r: Requirements, enforceFormat: boolean, generation = false) {
  if (!rows.length) return [];
  const errors = enforceFormat ? identityErrors(rows,r,generation) : [];
  const alternate = r.alternating || rows.some(x => x.intent?.alternating);
  const first = rows[0].scene;
  if (alternate && r.separate && !r.alternating)
    return [...errors,diagnostic(first,"order","separate","alternating","separate shots do not imply alternation")];
  if (!alternate && !r.separate) return errors;
  for (const {identity,color} of r.roles) {
    const shots = rows.filter(x => x.positive.present.has(identity));
    const mismatch = shots.find(x => !x.positive.present.has(color));
    if (!shots.length || mismatch)
      errors.push(diagnostic(mismatch?.scene ?? first,"wardrobe","assigned","missing","include the requested " + identity + " in " + color + " in separate shots"));
  }
  if (!alternate) return errors;
  const ids = rows.map(({scene,positive,intent}) => {
    if (intent && (!intent.alternating || intent.cast.length !== 1))
      errors.push(diagnostic(scene,"order","alternating","intent-mismatch","inconsistent alternation intent"));
    const matches = identities.filter(k => positive.present.has(k));
    if (r.roles.length === 2 && matches.length !== 1)
      errors.push(diagnostic(scene,"cast","one-identity","ambiguous","expected one distinct identity per scene"));
    return matches.length === 1 ? matches[0] : intent?.cast[0]?.trim().toLowerCase();
  });
  if (r.start && ids[0] !== r.start) errors.push(diagnostic(first,"order","requested-first","mismatch","wrong starting heroine"));
  const wrong = ids.findIndex((id,i) => !id || id === ids[i-1] || (i >= 2 && id !== ids[i-2]));
  if (ids.length < 2 || wrong >= 0)
    errors.push(diagnostic(rows[wrong]?.scene ?? first,"order","alternating","invalid","alternate identities in adjacent scenes"));
  return errors;
}

// Imported plans without a version have never required intent or v4 scene defaults.
export function unversionedErrors(text: string, negative: string, opts: {
  custom?: boolean; legacy?: boolean; lightFreedom?: boolean; requireAge?: boolean;
}) {
  const p = readUnversioned(text,negative);
  const errors: string[] = [];
  if (opts.lightFreedom && p.lightBanned) errors.push("contains brushing or camera");
  if (!opts.custom && !opts.lightFreedom) for (const w of p.banned) errors.push('contains banned phrase "' + w + '"');
  if (opts.legacy) return errors;
  if (!opts.custom && !(opts.lightFreedom ? p.adult : p.woman))
    errors.push(opts.lightFreedom ? "must explicitly mark the heroine adult" : 'must say "adult woman"');
  if (opts.requireAge && !p.ageCount) errors.push("must state a concrete adult age (21+)");
  if (p.underage) errors.push("any stated adult age must be 21+");
  const current = !p.count && p.figure && p.proportional;
  if (!current && !opts.custom && !opts.lightFreedom && (p.count !== 1 || p.plural))
    errors.push(`must contain the exact phrase "huge breast" exactly once (found ${p.count})`);
  return errors;
}
