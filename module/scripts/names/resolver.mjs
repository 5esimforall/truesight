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
 * @template K
 * @param {Map<K, SourceSet>} map
 * @param {K} key
 * @param {string} value
 */
function recordSource(map, key, value) {
  const existing = map.get(key);
  if (existing === undefined) {
    map.set(key, value);
  } else if (typeof existing === 'string') {
    if (existing !== value) {
      const set = new Set();
      set.add(existing);
      set.add(value);
      map.set(key, set);
    }
  } else {
    existing.add(value);
  }
}
/**
 * @template K
 * @param {Map<K, SourceSet>} into
 * @param {Map<K, SourceSet> | null | undefined} from
 */
function mergeSources(into, from) {
  if (!from) return;
  for (const [name, sources] of from) {
    const dest = into.get(name);
    if (typeof sources === 'string') {
      if (dest === undefined) {
        into.set(name, sources);
      } else if (typeof dest === 'string') {
        if (dest !== sources) {
          const set = new Set();
          set.add(dest);
          set.add(sources);
          into.set(name, set);
        }
      } else {
        dest.add(sources);
      }
    } else if (dest === undefined) {
      into.set(name, new Set(sources));
    } else if (typeof dest === 'string') {
      const set = new Set(sources);
      set.add(dest);
      into.set(name, set);
    } else {
      for (const source of sources) dest.add(source);
    }
  }
}
/**
 * @param {Map<string | null, SourceSet>} candidates
 * @returns {AliasCandidateDescription[]}
 */
function describe(candidates) {
  return Array.from(candidates, ([englishName, sources]) => ({
    englishName,
    sources: typeof sources === 'string' ? [sources] : [...sources].sort()
  }))
    .sort((a, b) => String(a.englishName).localeCompare(String(b.englishName)));
}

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
  /**
   * @param {Map<string | null, SourceSet>} candidates
   * @param {string | null | (string | null)[] | undefined} resolved
   * @param {string} source
   */
  function recordResolved(candidates, resolved, source) {
    if (resolved === undefined) return;
    if (Array.isArray(resolved)) {
      for (let i = 0; i < resolved.length; i++) recordSource(candidates, resolved[i], source);
    } else {
      recordSource(candidates, resolved, source);
    }
  }
  /**
   * @param {Set<string | null>} set
   * @param {string | null | (string | null)[] | undefined} resolved
   */
  function addResolvedTargets(set, resolved) {
    if (resolved === undefined) return;
    if (Array.isArray(resolved)) {
      for (let i = 0; i < resolved.length; i++) set.add(resolved[i]);
    } else {
      set.add(resolved);
    }
  }
  /**
   * @param {Map<string | null, SourceSet>} candidates
   * @param {unknown} name
   * @param {string} source
   */
  function recordEmbedded(candidates, name, source) {
    if (!english(name)) return;
    const matched = embeddedByFold.get(folded(name));
    if (matched) for (let i = 0; i < matched.length; i++) recordSource(candidates, matched[i], source);
  }
  /** @type {Map<string, Map<string | null, SourceSet>>} */
  const evidence = new Map();
  /** @type {Map<string, Set<string>>} */
  const identifiers = new Map();
  /** @type {Map<string, AliasGroupTarget>} */
  const groupTargets = new Map();
  /** @type {Map<string, Set<string | null>>} */
  const disambiguationCandidates = new Map();
  /** @param {string} displayName */
  function forName(displayName) {
    let entry = evidence.get(displayName);
    if (!entry) { entry = new Map(); evidence.set(displayName, entry); }
    return entry;
  }
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (scope && !matchesScope(pair)) continue;
    const {translatedName, englishName, source, identifier} = pair;
    const candidates = forName(translatedName);
    if (!englishName) { recordSource(candidates, null, source); continue; }
    const resolved = resolveTargets(englishName);
    recordResolved(candidates, resolved, source);
    const id = validIdentifier(identifier);
    if (id && resolved !== undefined) {
      if (Array.isArray(resolved)) {
        for (let j = 0; j < resolved.length; j++) if (typeof resolved[j] === 'string') record(identifiers, resolved[j], id);
      } else if (typeof resolved === 'string') {
        record(identifiers, resolved, id);
      }
    }
    const parts = getBilingual(translatedName);
    if (!parts) recordResolved(forName(translatedName + ' ' + englishName), resolved, source);
    else {
      recordEmbedded(candidates, parts.english, source);
      if (folded(parts.english) === folded(englishName)) recordResolved(forName(parts.chinese), resolved, source);
    }
  }

  // Collect from independent sources first. One cluster must never use another
  // cluster's guesses as input. Names remain exact keys in CPR's global table.
  /** @typedef {{ group: string, members: readonly NameEvidenceEntry[], candidates: Map<string | null, SourceSet>, displays: Set<string> }} GroupPlan */
  /** @type {GroupPlan[]} */
  const plans = [];
  for (const [group, rawMembers] of groups) {
    const members = scope ? rawMembers.filter(matchesScope) : rawMembers;
    if (!members.length) continue;
    /** @type {Map<string | null, SourceSet>} */
    const candidates = new Map();
    /** @type {Set<string | null> | null} */
    let directCandidates = null;
    /** @type {Set<string>} */
    const displays = new Set();
    /**
     * @param {Set<string | null>} memberDirect
     * @param {unknown} name
     * @param {string} source
     */
    const recordBoth = (memberDirect, name, source) => {
      const resolved = resolveTargets(name);
      if (resolved === undefined) return;
      recordResolved(candidates, resolved, source);
      addResolvedTargets(memberDirect, resolved);
    };
    for (let i = 0; i < members.length; i++) {
      const {displayName, originalName, source, lookupNames: memberLookupNames, identifier} = members[i];
      /** @type {Set<string | null>} */
      const memberDirect = new Set();
      if (han.test(displayName)) displays.add(displayName);
      mergeSources(candidates, evidence.get(displayName));
      const parts = getBilingual(displayName);
      if (parts) {
        const matched = english(parts.english) ? embeddedByFold.get(folded(parts.english)) : undefined;
        if (matched && matched.length) {
          /** @type {Set<string | null>} */
          const embeddedTargets = new Set();
          for (let j = 0; j < matched.length; j++) {
            const target = matched[j];
            recordSource(candidates, target, source);
            memberDirect.add(target);
            embeddedTargets.add(target);
          }
          const translated = evidence.get(parts.chinese);
          // A complete bilingual name may disambiguate a known translation,
          // but it must not contradict every known English original.
          if (translated) {
            let hasTranslatedNonNull = false, hasOverlap = false;
            for (const name of translated.keys()) {
              if (name !== null) {
                hasTranslatedNonNull = true;
                if (embeddedTargets.has(name)) { hasOverlap = true; break; }
              }
            }
            if (hasTranslatedNonNull && !hasOverlap) {
              mergeSources(candidates, translated);
              for (const name of translated.keys()) memberDirect.add(name);
            }
          }
        }
      } else {
        recordBoth(memberDirect, displayName, source);
      }
      recordBoth(memberDirect, originalName, source);
      if (memberLookupNames?.length) {
        for (let j = 0; j < memberLookupNames.length; j++) recordBoth(memberDirect, memberLookupNames[j], source);
      }
      if (Object.hasOwn(existingAliases, displayName)) {
        const target = existingAliases[displayName];
        const normalizedTarget = typeof target === 'string' ? target : null;
        const aliasSource = 'existingAliases#' + displayName;
        recordSource(candidates, normalizedTarget, aliasSource);
        memberDirect.add(normalizedTarget);
      }
      if (members.length === 1) directCandidates = memberDirect;
      else if (memberDirect.size) {
        if (!directCandidates) directCandidates = memberDirect;
        else for (const target of memberDirect) directCandidates.add(target);
      }
      const id = validIdentifier(identifier);
      if (id && memberDirect.size) {
        for (const target of memberDirect) if (typeof target === 'string') record(identifiers, target, id);
      }
    }
    if (displays.size && directCandidates?.size === 1 && !directCandidates.has(null)) {
      const target = directCandidates.values().next().value;
      if (typeof target === 'string' && lookupNames.has(target)) {
        const displaySet = new Set(displays);
        for (let i = 0; i < members.length; i++) {
          const uuid = canonicalUuid({uuid: members[i].source, documentType: 'Item'});
          if (uuid) groupTargets.set(uuid, {target, displays: displaySet});
        }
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
   * @param {Map<string | null, SourceSet>} combined
   * @param {Set<string>} displays
   */
  function finishComponent(component, combined, displays) {
    if (combined.size > 1 || combined.has(null)) {
      for (const name of displays) {
        blocked.add(name);
        for (const candidate of combined.keys()) record(disambiguationCandidates, name, candidate);
      }
      /** @type {string[]} */
      const originals = [];
      for (const name of combined.keys()) if (name !== null) originals.push(name);
      /** @type {AliasClusterError['reason']} */
      const reason = originals.filter(name => lookupNames.has(name)).length > 1 ? 'multiple-lookup-targets'
        : originals.length > 1 ? 'conflicting-originals' : 'unknown-original';
      report.clusterErrors.push({
        reason,
        groups: component.length === 1 ? [component[0].group] : component.map(p => p.group).sort(),
        members: (component.length === 1 ? [...component[0].members] : component.flatMap(p => p.members))
          .sort((a, b) => a.source.localeCompare(b.source)),
        candidates: describe(combined)
      });
      return;
    }
    if (component.length === 1) {
      for (const name of displays) mergeSources(forName(name), combined);
      return;
    }
    for (let i = 0; i < component.length; i++) {
      const plan = component[i];
      for (const name of plan.displays) mergeSources(forName(name), plan.candidates);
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
    /** @type {Map<string | null, SourceSet>} */
    const combined = new Map();
    /** @type {Set<string>} */
    const displays = new Set();
    for (let j = 0; j < component.length; j++) {
      const plan = component[j];
      mergeSources(combined, plan.candidates);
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
    if (candidates.size > 1 || candidates.has(null)) {
      for (const candidate of candidates.keys()) record(disambiguationCandidates, displayName, candidate);
      report.conflicts.push({displayName, reason: candidates.has(null) ? 'unknown-original' : 'ambiguous-name',
        candidates: describe(candidates)});
      continue;
    }
    if (blocked.has(displayName)) continue;
    if (displayName in existingAliases || lookupNames.has(displayName)) { report.existing++; continue; }
    const lookupName = candidates.keys().next().value;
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
      existingAliases: Object.assign(Object.create(null), existingAliases)
    }
  };
}

/**
 * @param {AliasPlan | null | undefined} plan
 * @param {AliasLookupItem | null | undefined} item
 * @returns {string | null}
 */
export function resolveItemAlias(plan, item) {
  if (!plan || !item || typeof item.name !== 'string') return null;
  if (plan.aliases?.has(item.name)) return plan.aliases.get(item.name) ?? null;
  const info = plan.disambiguation;
  if (!info || !han.test(item.name)) return null;
  if (Object.hasOwn(info.existingAliases, item.name) || info.lookupNames.has(item.name)) return null;
  /** @param {string | null | undefined} target */
  const eligible = target => typeof target === 'string' && info.lookupNames.has(target) ? target : null;

  for (const raw of [item.uuid, item._stats?.compendiumSource]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const match = info.groupTargets.get(canonicalUuid({uuid: raw, documentType: 'Item'}));
    if (match?.displays.has(item.name)) return eligible(match.target);
  }

  const parts = bilingualParts(item.name);
  const candidates = info.candidates.get(item.name) ?? (parts ? info.candidates.get(parts.chinese) : null);
  const known = [...(candidates ?? [])].filter(/** @returns {name is string} */ name => typeof name === 'string');
  if (!known.length) return null;

  const original = [item.flags?.babele?.originalName, item.originalName].find(english);
  if (original) {
    const matches = known.filter(name => fold(name) === fold(original)
      || Object.entries(info.existingAliases).some(([alias, target]) => target === name && fold(alias) === fold(original)));
    return matches.length === 1 ? eligible(matches[0]) : null;
  }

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
