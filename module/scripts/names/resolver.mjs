// @ts-check
/** @typedef {import('../../../types/api-v1.d.ts').AliasCandidateDescription} AliasCandidateDescription */
/** @typedef {import('../../../types/api-v1.d.ts').AliasClusterError} AliasClusterError */
/** @typedef {import('../../../types/api-v1.d.ts').AliasConflictEntry} AliasConflictEntry */
/** @typedef {import('../../../types/api-v1.d.ts').AliasGroupTarget} AliasGroupTarget */
/** @typedef {import('../../../types/api-v1.d.ts').AliasLookupItem} AliasLookupItem */
/** @typedef {import('../../../types/api-v1.d.ts').AliasPlan} AliasPlan */
/** @typedef {import('../../../types/api-v1.d.ts').AliasPlanReport} AliasPlanReport */
/** @typedef {import('../../../types/api-v1.d.ts').NameEvidenceEntry} NameEvidenceEntry */
/** @typedef {import('../../../types/api-v1.d.ts').PlanAliasesInput} PlanAliasesInput */
/** @typedef {import('../../../types/api-v1.d.ts').ScopeEvidence} ScopeEvidence */
import {rulesEdition} from './scope.mjs';
import {canonicalUuid} from '../catalog/identity.mjs';
import {validIdentifier} from '../catalog/item-identity.mjs';

const ascii = /[A-Za-z]/;
const han = /\p{Script=Han}/u;
const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const MULTISPACE = /\s\s+|[\t\r\n\f\v]/;
const PURE_CJK = /^[\u4E00-\u9FFF\u3400-\u4DBF0-9\s·，、：:（）()《》“”「」『』—\-+./']*$/;

/** @param {unknown} name @returns {name is string} */
const english = name => typeof name === 'string' && ascii.test(name) && !han.test(name);
/** @param {string} name */
const fold = name => {
  if (PRINTABLE_ASCII.test(name)) {
    const lower = name.trim().toLowerCase();
    return MULTISPACE.test(lower) ? lower.replace(/\s+/g, ' ') : lower;
  }
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
};
/** @param {string} value */
const slug = value => fold(value).replace(/’/g, "'").replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** @typedef {string | Set<string>} SourceSet */
/** @typedef {{ target: string | null; sources: SourceSet }} SingleCandidate */
/** @typedef {SingleCandidate | Map<string | null, SourceSet>} CandidateCollection */

// Split only a complete English side, never search for known spell names as substrings.
/** @param {string} name */
function bilingualParts(name) {
  if (!han.test(name) || PURE_CJK.test(name)) return null;
  const normalized = name.normalize('NFKC').trim();
  if (!ascii.test(normalized)) return null;
  const parens = normalized.endsWith(')');
  const parts = (parens ? normalized.match(/^([^A-Za-z]+?)\s*\(([^()]+)\)$/u) : null)
    ?? normalized.match(/^([^A-Za-z]+?)\s+([A-Za-z].*)$/u)
    ?? normalized.match(/^([^A-Za-z]*\p{Script=Han})([A-Za-z].*)$/u);
  if (parts && han.test(parts[1]) && english(parts[2])) return {chinese: parts[1].trim(), english: parts[2]};
  const reversed = (parens ? normalized.match(/^([^()]+?)\s*\(([^A-Za-z]+)\)$/u) : null)
    ?? normalized.match(/^(.+?)\s+([^A-Za-z]+)$/u)
    ?? normalized.match(/^(.+?[A-Za-z])(\p{Script=Han}[^A-Za-z]*)$/u);
  return reversed && english(reversed[1]) && han.test(reversed[2])
    ? {chinese: reversed[2].trim(), english: reversed[1]} : null;
}

/**
 * @template K, V
 * @param {Map<K, Set<V>>} map
 * @param {K} key
 * @param {V} value
 */
function record(map, key, value) {
  let set = map.get(key);
  if (!set) { set = new Set(); map.set(key, set); }
  set.add(value);
}
/**
 * @param {SourceSet} sources
 * @param {string} value
 * @returns {SourceSet}
 */
function addToSourceSet(sources, value) {
  if (typeof sources === 'string') {
    if (sources === value) return sources;
    /** @type {Set<string>} */
    const set = new Set();
    set.add(sources);
    set.add(value);
    return set;
  }
  sources.add(value);
  return sources;
}

/**
 * @param {SourceSet} dest
 * @param {SourceSet} src
 * @returns {SourceSet}
 */
function mergeSourceSets(dest, src) {
  if (typeof src === 'string') return addToSourceSet(dest, src);
  if (typeof dest === 'string') {
    const set = new Set(src);
    set.add(dest);
    return set;
  }
  for (const s of src) dest.add(s);
  return dest;
}

/**
 * @param {SourceSet} src
 * @returns {SourceSet}
 */
const cloneSourceSet = src => typeof src === 'string' ? src : new Set(src);

/**
 * @param {CandidateCollection | null | undefined} col
 * @param {string | null} target
 * @param {string} source
 * @returns {CandidateCollection}
 */
function addCandidate(col, target, source) {
  if (!col) return {target, sources: source};
  if (!(col instanceof Map)) {
    if (col.target === target) {
      col.sources = addToSourceSet(col.sources, source);
      return col;
    }
    /** @type {Map<string | null, SourceSet>} */
    const map = new Map();
    map.set(col.target, col.sources);
    map.set(target, source);
    return map;
  }
  const existing = col.get(target);
  col.set(target, existing === undefined ? source : addToSourceSet(existing, source));
  return col;
}

/**
 * @param {CandidateCollection | null | undefined} into
 * @param {CandidateCollection | null | undefined} from
 * @returns {CandidateCollection | null}
 */
function mergeCandidateCollections(into, from) {
  if (!from) return into ?? null;
  if (!into) {
    if (!(from instanceof Map)) return {target: from.target, sources: cloneSourceSet(from.sources)};
    /** @type {Map<string | null, SourceSet>} */
    const copy = new Map();
    for (const [k, v] of from) copy.set(k, cloneSourceSet(v));
    return copy;
  }
  if (!(from instanceof Map)) {
    const clonedSrc = cloneSourceSet(from.sources);
    if (!(into instanceof Map)) {
      if (into.target === from.target) {
        into.sources = mergeSourceSets(into.sources, clonedSrc);
        return into;
      }
      /** @type {Map<string | null, SourceSet>} */
      const map = new Map();
      map.set(into.target, into.sources);
      map.set(from.target, clonedSrc);
      return map;
    }
    const dest = into.get(from.target);
    into.set(from.target, dest === undefined ? clonedSrc : mergeSourceSets(dest, clonedSrc));
    return into;
  }
  /** @type {Map<string | null, SourceSet>} */
  let map;
  if (into instanceof Map) {
    map = into;
  } else {
    map = new Map();
    map.set(into.target, into.sources);
  }
  for (const [name, srcSet] of from) {
    const dest = map.get(name);
    map.set(name, dest === undefined ? cloneSourceSet(srcSet) : mergeSourceSets(dest, srcSet));
  }
  return map;
}

/**
 * @param {CandidateCollection | null | undefined} candidates
 * @returns {AliasCandidateDescription[]}
 */
function describeCandidates(candidates) {
  if (!candidates) return [];
  if (!(candidates instanceof Map)) {
    return [{
      englishName: candidates.target,
      sources: typeof candidates.sources === 'string' ? [candidates.sources] : [...candidates.sources].sort()
    }];
  }
  return Array.from(candidates, ([englishName, sources]) => ({
    englishName,
    sources: typeof sources === 'string' ? [sources] : [...sources].sort()
  }))
    .sort((a, b) => String(a.englishName).localeCompare(String(b.englishName)));
}

/** @param {CandidateCollection | null | undefined} col @returns {boolean} */
const isConflictingCandidates = col => col instanceof Map ? (col.size > 1 || col.has(null)) : col ? col.target === null : false;

/**
 * @param {PlanAliasesInput} input
 * @returns {AliasPlan}
 */
export function planAliases({pairs, lookupNames, existingAliases = {}, groups = new Map(), scope = null}) {
  /** @type {Map<string, string>} */
  const aliases = new Map();
  /** @type {Map<string, Set<string>>} */
  const spellings = new Map();
  /** @type {Map<string, string>} */
  const foldCache = new Map();
  /** @type {Map<string, {chinese: string, english: string} | null>} */
  const bilingualCache = new Map();
  /** @param {string} name */
  const folded = name => {
    if (PRINTABLE_ASCII.test(name)) return fold(name);
    let cached = foldCache.get(name);
    if (cached === undefined) {
      cached = fold(name);
      foldCache.set(name, cached);
    }
    return cached;
  };
  /** @param {string} name */
  const getBilingual = name => {
    let cached = bilingualCache.get(name);
    if (cached === undefined) {
      cached = bilingualParts(name);
      bilingualCache.set(name, cached);
    }
    return cached;
  };
  const scopeRules = scope?.rules ?? null;
  const scopeTypes = scope?.types ? new Set(scope.types) : null;
  const scopeCategory = scope?.category ?? null;
  const scopeExcluded = scope?.excludeCategories?.length ? new Set(scope.excludeCategories) : null;
  const scopeActorType = scope?.actorType ?? null;
  /** @param {ScopeEvidence} ev */
  const matchesScope = ev => {
    if (!scope) return true;
    const r = rulesEdition(ev.rules);
    if (r && scopeRules && r !== scopeRules) return false;
    if (ev.type && scopeTypes && !scopeTypes.has(ev.type)) return false;
    if (scopeCategory && ev.category && ev.category !== scopeCategory) return false;
    if (scopeExcluded && ev.category && scopeExcluded.has(ev.category)) return false;
    if (scopeActorType && ev.actorType && ev.actorType !== scopeActorType) return false;
    return true;
  };

  for (const name of lookupNames) if (english(name)) record(spellings, folded(name), name);
  for (const name in existingAliases) if (Object.hasOwn(existingAliases, name) && english(name)) record(spellings, folded(name), name);
  /** @type {Map<string, (string | null)[]>} */
  const targetsByFold = new Map();
  /** @type {Map<string, string[]>} */
  const embeddedByFold = new Map();
  for (const [foldedName, set] of spellings) {
    /** @type {(string | null)[]} */
    const all = [];
    /** @type {string[]} */
    const matched = [];
    for (const spelling of set) {
      const raw = Object.hasOwn(existingAliases, spelling) ? existingAliases[spelling] : spelling;
      const target = typeof raw === 'string' ? raw : null;
      all.push(target);
      if (target !== null && lookupNames.has(target)) matched.push(target);
    }
    targetsByFold.set(foldedName, all);
    if (matched.length) embeddedByFold.set(foldedName, matched);
  }
  // Resolve against the provider snapshot, before publishing any aliases.
  /** @param {unknown} name @returns {string | null | (string | null)[] | undefined} */
  function resolveTargets(name) {
    if (!english(name)) return undefined;
    const hit = targetsByFold.get(folded(name));
    if (hit) return hit;
    const raw = Object.hasOwn(existingAliases, name) ? existingAliases[name] : name;
    return typeof raw === 'string' ? raw : null;
  }
  /** @type {Map<string, CandidateCollection | null>} */
  const evidence = new Map();
  /** @type {Map<string, Set<string>>} */
  const identifiers = new Map();
  /** @type {Map<string, AliasGroupTarget>} */
  const groupTargets = new Map();
  /** @type {Map<string, Set<string | null>>} */
  const disambiguationCandidates = new Map();

  /** @param {string} displayName */
  function ensureEvidence(displayName) {
    if (!evidence.has(displayName)) evidence.set(displayName, null);
  }
  /**
   * @param {string} displayName
   * @param {string | null} target
   * @param {string} source
   */
  function addEvidence(displayName, target, source) {
    evidence.set(displayName, addCandidate(evidence.get(displayName), target, source));
  }
  /**
   * @param {string} displayName
   * @param {string | null | (string | null)[] | undefined} resolved
   * @param {string} source
   */
  function addResolvedEvidence(displayName, resolved, source) {
    if (resolved === undefined) return;
    if (Array.isArray(resolved)) {
      let cur = evidence.get(displayName) ?? null;
      for (let i = 0; i < resolved.length; i++) cur = addCandidate(cur, resolved[i], source);
      evidence.set(displayName, cur);
    } else {
      evidence.set(displayName, addCandidate(evidence.get(displayName), resolved, source));
    }
  }
  /**
   * @param {string} displayName
   * @param {CandidateCollection | null | undefined} from
   */
  function mergeIntoEvidence(displayName, from) {
    if (!from) { ensureEvidence(displayName); return; }
    evidence.set(displayName, mergeCandidateCollections(evidence.get(displayName), from));
  }

  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (scope && !matchesScope(pair)) continue;
    const {translatedName, englishName, source, identifier} = pair;
    if (!englishName) { addEvidence(translatedName, null, source); continue; }
    const resolved = resolveTargets(englishName);
    addResolvedEvidence(translatedName, resolved, source);
    const id = validIdentifier(identifier);
    if (id && resolved !== undefined) {
      if (Array.isArray(resolved)) {
        for (let j = 0; j < resolved.length; j++) if (typeof resolved[j] === 'string') record(identifiers, resolved[j], id);
      } else if (typeof resolved === 'string') {
        record(identifiers, resolved, id);
      }
    }
    const parts = getBilingual(translatedName);
    if (!parts) addResolvedEvidence(translatedName + ' ' + englishName, resolved, source);
    else {
      if (english(parts.english)) {
        const matched = embeddedByFold.get(folded(parts.english));
        if (matched) addResolvedEvidence(translatedName, matched, source);
      }
      if (folded(parts.english) === folded(englishName)) addResolvedEvidence(parts.chinese, resolved, source);
    }
  }

  // Collect from independent sources first. One cluster must never use another
  // cluster's guesses as input. Names remain exact keys in CPR's global table.
  /** @typedef {{ group: string, members: readonly NameEvidenceEntry[], candidates: CandidateCollection | null, displays: Set<string> }} GroupPlan */
  /** @type {GroupPlan[]} */
  const plans = [];
  for (const [group, rawMembers] of groups) {
    const members = scope ? rawMembers.filter(matchesScope) : rawMembers;
    if (!members.length) continue;
    /** @type {CandidateCollection | null} */
    let candidates = null;
    /** @type {string | null | undefined} */
    let groupDirectTarget;
    let groupDirectConflict = Boolean(false);
    /** @type {Set<string>} */
    const displays = new Set();
    /** @param {string | null} target */
    const trackGroupTarget = target => {
      if (groupDirectConflict) return;
      if (target === null) groupDirectConflict = true;
      else if (groupDirectTarget === undefined) groupDirectTarget = target;
      else if (groupDirectTarget !== target) groupDirectConflict = true;
    };
    for (let i = 0; i < members.length; i++) {
      const {displayName, originalName, source, lookupNames: memberLookupNames, identifier} = members[i];
      /** @type {string | null | undefined} */
      let directTarget;
      /** @type {Set<string | null> | null} */
      let directSet = /** @type {Set<string | null> | null} */ (null);
      /** @param {string | null} val */
      const addDirect = val => {
        trackGroupTarget(val);
        if (directSet) directSet.add(val);
        else if (directTarget === undefined) directTarget = val;
        else if (directTarget !== val) {
          directSet = new Set();
          directSet.add(directTarget);
          directSet.add(val);
        }
      };
      /** @param {unknown} name */
      const recordBoth = name => {
        const resolved = resolveTargets(name);
        if (resolved === undefined) return;
        if (Array.isArray(resolved)) {
          for (let j = 0; j < resolved.length; j++) {
            candidates = addCandidate(candidates, resolved[j], source);
            addDirect(resolved[j]);
          }
        } else {
          candidates = addCandidate(candidates, resolved, source);
          addDirect(resolved);
        }
      };
      if (han.test(displayName)) displays.add(displayName);
      const evForDisplay = evidence.get(displayName);
      if (evForDisplay) candidates = mergeCandidateCollections(candidates, evForDisplay);
      const parts = getBilingual(displayName);
      if (parts) {
        const matched = english(parts.english) ? embeddedByFold.get(folded(parts.english)) : undefined;
        if (matched && matched.length) {
          /** @type {Set<string | null>} */
          const embeddedTargets = new Set();
          for (let j = 0; j < matched.length; j++) {
            const target = matched[j];
            candidates = addCandidate(candidates, target, source);
            addDirect(target);
            embeddedTargets.add(target);
          }
          const translated = evidence.get(parts.chinese);
          // A complete bilingual name may disambiguate a known translation,
          // but it must not contradict every known English original.
          if (translated) {
            let hasTranslatedNonNull = false, hasOverlap = false;
            if (!(translated instanceof Map)) {
              if (translated.target !== null) {
                hasTranslatedNonNull = true;
                hasOverlap = embeddedTargets.has(translated.target);
              }
            } else {
              for (const name of translated.keys()) {
                if (name !== null) {
                  hasTranslatedNonNull = true;
                  if (embeddedTargets.has(name)) { hasOverlap = true; break; }
                }
              }
            }
            if (hasTranslatedNonNull && !hasOverlap) {
              candidates = mergeCandidateCollections(candidates, translated);
              if (!(translated instanceof Map)) addDirect(translated.target);
              else for (const name of translated.keys()) addDirect(name);
            }
          }
        }
      } else {
        recordBoth(displayName);
      }
      recordBoth(originalName);
      if (memberLookupNames?.length) {
        for (let j = 0; j < memberLookupNames.length; j++) recordBoth(memberLookupNames[j]);
      }
      if (Object.hasOwn(existingAliases, displayName)) {
        const rawTarget = existingAliases[displayName];
        const normalizedTarget = typeof rawTarget === 'string' ? rawTarget : null;
        candidates = addCandidate(candidates, normalizedTarget, 'existingAliases#' + displayName);
        addDirect(normalizedTarget);
      }
      const id = validIdentifier(identifier);
      if (id && directTarget !== undefined) {
        const set = /** @type {Set<string | null> | null} */ (directSet);
        if (set) {
          for (const target of set) if (typeof target === 'string') record(identifiers, target, id);
        } else if (typeof directTarget === 'string') {
          record(identifiers, directTarget, id);
        }
      }
    }
    if (displays.size && !groupDirectConflict && typeof groupDirectTarget === 'string' && lookupNames.has(groupDirectTarget)) {
      const displaySet = new Set(displays);
      for (let i = 0; i < members.length; i++) {
        const uuid = canonicalUuid({uuid: members[i].source, documentType: 'Item'});
        if (uuid) groupTargets.set(uuid, {target: groupDirectTarget, displays: displaySet});
      }
    }
    plans.push({group, members, candidates, displays});
  }
  // Every plan resolves one output scope. All groups sharing an exact key
  // within that scope must agree before either can publish it.
  /** @type {Map<string, GroupPlan | Set<GroupPlan>>} */
  const byDisplay = new Map();
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    for (const name of plan.displays) {
      const existing = byDisplay.get(name);
      if (existing === undefined) {
        byDisplay.set(name, plan);
      } else if (existing instanceof Set) {
        existing.add(plan);
      } else if (existing !== plan) {
        const set = new Set();
        set.add(existing);
        set.add(plan);
        byDisplay.set(name, set);
      }
    }
  }
  /** @type {Set<GroupPlan>} */
  const visited = new Set();
  /** @type {Set<string>} */
  const blocked = new Set();
  /** @type {Omit<AliasPlanReport, 'scope'>} */
  const report = {status: 'ready', planned: 0, existing: 0, unsupported: 0, conflicts: [], clusterErrors: []};
  /**
   * @param {GroupPlan[]} component
   * @param {CandidateCollection | null} combined
   * @param {Set<string>} displays
   */
  function finishComponent(component, combined, displays) {
    if (combined && isConflictingCandidates(combined)) {
      /** @type {string[]} */
      const originals = [];
      if (!(combined instanceof Map)) {
        for (const name of displays) {
          blocked.add(name);
          record(disambiguationCandidates, name, combined.target);
        }
        if (combined.target !== null) originals.push(combined.target);
      } else {
        for (const name of displays) {
          blocked.add(name);
          for (const candidate of combined.keys()) record(disambiguationCandidates, name, candidate);
        }
        for (const name of combined.keys()) if (name !== null) originals.push(name);
      }
      /** @type {AliasClusterError['reason']} */
      const reason = originals.filter(name => lookupNames.has(name)).length > 1 ? 'multiple-lookup-targets'
        : originals.length > 1 ? 'conflicting-originals' : 'unknown-original';
      report.clusterErrors.push({
        reason,
        groups: component.length === 1 ? [component[0].group] : component.map(p => p.group).sort(),
        members: (component.length === 1 ? [...component[0].members] : component.flatMap(p => p.members))
          .sort((a, b) => a.source.localeCompare(b.source)),
        candidates: describeCandidates(combined)
      });
      return;
    }
    if (component.length === 1) {
      for (const name of displays) mergeIntoEvidence(name, combined);
      return;
    }
    for (let i = 0; i < component.length; i++) {
      const plan = component[i];
      for (const name of plan.displays) mergeIntoEvidence(name, plan.candidates);
    }
  }
  for (let i = 0; i < plans.length; i++) {
    const seed = plans[i];
    if (visited.has(seed)) continue;
    visited.add(seed);
    let isolated = true;
    for (const name of seed.displays) {
      if (byDisplay.get(name) instanceof Set) { isolated = false; break; }
    }
    if (isolated) {
      finishComponent([seed], seed.candidates, seed.displays);
      continue;
    }
    const component = [seed];
    /** @type {CandidateCollection | null} */
    let combined = null;
    /** @type {Set<string>} */
    const displays = new Set();
    for (let j = 0; j < component.length; j++) {
      const plan = component[j];
      combined = mergeCandidateCollections(combined, plan.candidates);
      for (const name of plan.displays) {
        if (displays.has(name)) continue;
        displays.add(name);
        const entry = byDisplay.get(name);
        if (entry instanceof Set) {
          for (const shared of entry) {
            if (!visited.has(shared)) { visited.add(shared); component.push(shared); }
          }
        } else if (entry && !visited.has(entry)) {
          visited.add(entry);
          component.push(entry);
        }
      }
    }
    finishComponent(component, combined, displays);
  }
  if (report.clusterErrors.length) report.status = 'cluster-conflict';
  for (const [displayName, candidates] of evidence) {
    if (candidates && isConflictingCandidates(candidates)) {
      if (!(candidates instanceof Map)) {
        record(disambiguationCandidates, displayName, candidates.target);
        report.conflicts.push({displayName, reason: 'unknown-original', candidates: describeCandidates(candidates)});
      } else {
        for (const candidate of candidates.keys()) record(disambiguationCandidates, displayName, candidate);
        report.conflicts.push({displayName, reason: candidates.has(null) ? 'unknown-original' : 'ambiguous-name',
          candidates: describeCandidates(candidates)});
      }
      continue;
    }
    if (blocked.has(displayName)) continue;
    if (displayName in existingAliases || lookupNames.has(displayName)) { report.existing++; continue; }
    if (!candidates) { report.unsupported++; continue; }
    const lookupName = !(candidates instanceof Map) ? candidates.target : candidates.keys().next().value;
    if (typeof lookupName !== 'string' || !lookupNames.has(lookupName)) { report.unsupported++; continue; }
    aliases.set(displayName, lookupName);
    report.planned++;
  }
  return {
    aliases,
    report: {...report, scope: scope ?? null},
    disambiguation: {
      identifiers,
      groupTargets,
      candidates: disambiguationCandidates,
      lookupNames: new Set(lookupNames),
      existingAliases: Object.assign(Object.create(null), existingAliases),
      targetsByFold
    }
  };
}

/**
 * Resolve a document's explicit English original name against the provider's supported
 * lookup names and existing alias overrides, failing closed on unsupported or conflicting targets.
 * @param {import('../../../types/api-v1.d.ts').AliasDisambiguation} info
 * @param {string} original
 * @param {(target: string | null | undefined) => string | null} eligible
 * @returns {string | null}
 */
function resolveOriginalTarget(info, original, eligible) {
  const foldedOrig = fold(original);
  /** @type {(string | null)[] | undefined} */
  let rawTargets = info.targetsByFold instanceof Map ? info.targetsByFold.get(foldedOrig) : undefined;
  if (rawTargets === undefined && !(info.targetsByFold instanceof Map)) {
    /** @type {(string | null)[]} */
    const scanned = [];
    /** @type {Set<string>} */
    const seenSpellings = new Set();
    for (const name of info.lookupNames) {
      if (!english(name) || fold(name) !== foldedOrig || seenSpellings.has(name)) continue;
      seenSpellings.add(name);
      const raw = Object.hasOwn(info.existingAliases, name) ? info.existingAliases[name] : name;
      scanned.push(typeof raw === 'string' ? raw : null);
    }
    for (const name in info.existingAliases) {
      if (!Object.hasOwn(info.existingAliases, name) || !english(name) || fold(name) !== foldedOrig || seenSpellings.has(name)) continue;
      seenSpellings.add(name);
      const raw = info.existingAliases[name];
      scanned.push(typeof raw === 'string' ? raw : null);
    }
    if (scanned.length) rawTargets = scanned;
  }
  if (!rawTargets?.length) {
    if (Object.hasOwn(info.existingAliases, original)) {
      const raw = info.existingAliases[original];
      return typeof raw === 'string' ? eligible(raw) : null;
    }
    return null;
  }
  /** @type {Set<string | null>} */
  const unique = new Set(rawTargets);
  if (unique.size !== 1 || unique.has(null)) return null;
  return eligible(unique.values().next().value);
}

/**
 * @param {AliasPlan | null | undefined} plan
 * @param {AliasLookupItem | null | undefined} item
 * @returns {string | null}
 */
export function resolveItemAlias(plan, item) {
  if (!plan || !item || typeof item.name !== 'string') return null;
  const info = plan.disambiguation;
  if (!info || !han.test(item.name)) return plan.aliases?.get(item.name) ?? null;
  if (Object.hasOwn(info.existingAliases, item.name) || info.lookupNames.has(item.name)) return null;
  /** @param {string | null | undefined} target */
  const eligible = target => typeof target === 'string' && info.lookupNames.has(target) ? target : null;

  const explicitOriginals = [item.flags?.babele?.originalName, item.flags?.neptunium?.englishName, item.originalName].filter(english);
  if (explicitOriginals.length > 0) {
    if (new Set(explicitOriginals.map(fold)).size > 1) return null;
    return resolveOriginalTarget(info, explicitOriginals[0], eligible);
  }

  if (plan.aliases?.has(item.name)) return plan.aliases.get(item.name) ?? null;

  for (const raw of [item.uuid, item._stats?.compendiumSource]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const match = info.groupTargets.get(canonicalUuid({uuid: raw, documentType: 'Item'}));
    if (match?.displays.has(item.name)) return eligible(match.target);
  }

  const parts = bilingualParts(item.name);
  const candidates = info.candidates.get(item.name) ?? (parts ? info.candidates.get(parts.chinese) : null);
  const known = [...(candidates ?? [])].filter(/** @returns {name is string} */ name => typeof name === 'string');
  if (!known.length) return null;

  const id = validIdentifier(item.system?.identifier);
  if (id) {
    const matches = known.filter(name => slug(name) === id || info.identifiers.get(name)?.has(id));
    if (matches.length === 1) return eligible(matches[0]);
    if (matches.length > 1) return null;
  }

  if (parts) {
    const matches = known.filter(name => fold(name) === fold(parts.english));
    if (matches.length === 1) return eligible(matches[0]);
  }

  return null;
}
