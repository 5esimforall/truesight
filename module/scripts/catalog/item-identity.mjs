// @ts-check
/** Identity metadata, not display names or automation provider identifiers. */
/**
 * @typedef {import('../../../types/api-v1.d.ts').ReviewReason} ReviewReason
 * @typedef {import('../../../types/internal.d.ts').CatalogPreparedEnvironment} CatalogPreparedEnvironment
 * @typedef {import('../../../types/internal.d.ts').DescribedEntry} DescribedEntry
 * @typedef {import('../../../types/internal.d.ts').OwnerIdentity} OwnerIdentity
 * @typedef {import('../../../types/internal.d.ts').OwnerRegistry} OwnerRegistry
 */
export const ITEM_TYPES = Object.freeze(['weapon', 'equipment', 'consumable', 'tool', 'loot', 'race',
  'background', 'class', 'subclass', 'spell', 'feat', 'container', 'backpack', 'facility']);
export const DOCUMENT_TYPES = Object.freeze(['Actor', 'JournalEntry', 'JournalEntryPage', 'Macro', 'Scene',
  'RollTable', 'Playlist', 'Cards']);
export const IDENTITY_FIELDS = Object.freeze(['system.type', 'system.classIdentifier', 'system.requirements',
  'system.prerequisites', 'system.advancement', 'system.rarity', 'system.magicalBonus', '_stats.compendiumSource']);

const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const MULTISPACE = /\s\s+|[\t\r\n\f\v]/;
const IDENTIFIER_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const RESERVED_IDENTIFIERS = new Set(['none', 'unknown', 'undefined', 'null', 'spell', 'item']);
const ITEM_TYPE_SET = new Set(ITEM_TYPES);

/** @param {unknown} value */
const text = value => typeof value === 'string' ? value.trim() : '';
/** @param {unknown} value */
const nameKey = value => {
  const s = text(value);
  if (!s) return '';
  if (PRINTABLE_ASCII.test(s)) {
    const lower = s.toLowerCase();
    return MULTISPACE.test(lower) ? lower.replace(/\s+/g, ' ') : lower;
  }
  return s.normalize('NFKC').toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ');
};
/** @param {unknown} value @returns {string | null} */
export const validIdentifier = value => {
  const s = text(value);
  return s && IDENTIFIER_RE.test(s) && !RESERVED_IDENTIFIERS.has(s) ? s : null;
};
/** @param {readonly string[]} values */
const sorted = values => values.length <= 1 ? [...values] : [...new Set(values)].sort();
/** @param {unknown} value @returns {number | null} */
const level = value => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 20 ? value : null;
const ownerKinds = new Set(['class', 'subclass', 'race', 'background']);
const physical = new Set(['weapon', 'equipment', 'consumable', 'tool', 'loot', 'container', 'backpack']);
const categorical = new Set(['weapon', 'equipment', 'consumable', 'tool', 'loot', 'feat', 'facility']);
/**
 * @template K, V
 * @param {Map<K, V[]>} map
 * @param {K} key
 * @param {V} value
 */
function add(map, key, value) {
  let list = map.get(key);
  if (!list) { list = []; map.set(key, list); }
  list.push(value);
}
/**
 * @param {readonly string[]} a
 * @param {readonly string[]} b
 * @returns {boolean}
 */
function arraysEqual(a, b) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * @param {DescribedEntry} entry
 * @returns {OwnerIdentity | null}
 */
function owner(entry) {
  const {type, id, rules, system} = entry;
  if (entry.documentType !== 'Item' || !ownerKinds.has(type) || !id || !rules || entry.sourceConflict) return null;
  const classId = type === 'subclass' ? text(system.classIdentifier) || null : null;
  if (type === 'subclass' && !validIdentifier(classId)) return null;
  return {
    key: JSON.stringify([type, id, classId]),
    kind: type,
    id,
    rules,
    classIdentifier: classId
  };
}

/** Only explicit ItemGrant relationships establish ownership. Offering an
 * ItemChoice does not make every optional feat a feature of that class. */
/**
 * @param {Map<string, DescribedEntry>} entries
 * @returns {OwnerRegistry}
 */
export function prepareOwners(entries) {
  /** @type {Map<string, OwnerIdentity[]>} */
  const aliases = new Map();
  /** @type {Map<string, OwnerIdentity[]>} */
  const grants = new Map();
  /** @type {Map<string, OwnerIdentity[]>} */
  const identifiers = new Map();
  /** @type {Map<string, { type: string; identifier: string; classIdentifier: string | null }>} */
  const byKey = new Map();
  for (const entry of entries.values()) {
    const identity = owner(entry);
    if (!identity) continue;
    byKey.set(identity.key, {type: identity.kind, identifier: identity.id, classIdentifier: identity.classIdentifier});
    add(identifiers, `${identity.rules}:${identity.kind}:${identity.id}`, identity);
    const seenAliases = new Set();
    /** @param {unknown} raw */
    const addAliasName = raw => {
      const normalized = nameKey(raw);
      if (normalized && !seenAliases.has(normalized)) {
        seenAliases.add(normalized);
        add(aliases, `${identity.rules}:${normalized}`, identity);
      }
    };
    addAliasName(identity.id);
    for (let i = 0; i < entry.names.length; i++) {
      const name = entry.names[i];
      addAliasName(name);
      const bilingual = name.match(/^([\p{Script=Han}\s·，、：:（）()《》“”「」『』—-]+)\s+([A-Za-z][A-Za-z0-9\s'’:,()&.!+/-]*)$/u);
      if (bilingual && nameKey(bilingual[2]).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') === identity.id) {
        addAliasName(bilingual[1]);
        addAliasName(bilingual[2]);
      }
    }
    const advancements = entry.system.advancement;
    if (Array.isArray(advancements)) {
      for (let i = 0; i < advancements.length; i++) {
        const advancement = advancements[i];
        if (advancement?.type !== 'ItemGrant' || !Array.isArray(advancement.configuration?.items)) continue;
        const grantLevel = level(advancement.level);
        const items = advancement.configuration.items;
        for (let j = 0; j < items.length; j++) {
          const item = items[j];
          const uuid = text(typeof item === 'string' ? item : item?.uuid);
          if (/^Compendium\.[^.]+\.[^.]+\.Item\.[^.]+$/.test(uuid)) {
            add(grants, uuid, {...identity, level: grantLevel});
          }
        }
      }
    }
  }
  return {aliases, grants, identifiers, byKey};
}

/**
 * @param {DescribedEntry} entry
 * @param {OwnerRegistry} owners
 * @param {string} category
 * @returns {{ warning: ReviewReason } | { context: Record<string, unknown>; warning?: undefined }}
 */
function featureContext(entry, owners, category) {
  const {system, rules, uuid} = entry;
  const expected = category === 'class' ? ['class', 'subclass'] : category === 'race' ? ['race']
    : category === 'background' ? ['background'] : [];
  if ((system.requirements != null && typeof system.requirements !== 'string')
    || (system.prerequisites != null && (typeof system.prerequisites !== 'object' || Array.isArray(system.prerequisites)))) return {warning: 'type-context'};
  const requirements = text(system.requirements);
  const parsed = requirements ? requirements.match(/^(.+?)\s+(\d{1,2})(?:级)?$/u) : null;
  const requiredName = parsed ? parsed[1] : requirements;
  const suppliedLevel = system.prerequisites?.level;
  const parsedLevel = parsed ? Number(parsed[2]) : null;
  /** @type {number | null} */
  let featureLevel = null;
  if (suppliedLevel != null) {
    const validSupplied = level(suppliedLevel);
    if (validSupplied === null) return {warning: 'context-conflict'};
    featureLevel = validSupplied;
  }
  if (parsedLevel != null) {
    const validParsed = level(parsedLevel);
    if (validParsed === null || (featureLevel !== null && featureLevel !== validParsed)) return {warning: 'context-conflict'};
    featureLevel = validParsed;
  }
  /** @type {string[][]} */
  const evidence = [];
  /**
   * @param {OwnerIdentity[] | undefined} identities
   * @returns {OwnerIdentity[]}
   */
  const matching = identities => {
    if (!identities || !identities.length) return [];
    const out = [];
    for (let i = 0; i < identities.length; i++) {
      const o = identities[i];
      if (expected.includes(o.kind) && o.rules === rules) out.push(o);
    }
    return out;
  };
  const grantOwners = matching(owners.grants.get(uuid));
  if (grantOwners.length) {
    evidence.push(sorted(grantOwners.map(o => o.key)));
  }
  if (requiredName && expected.length) {
    const matched = matching(owners.aliases.get(`${rules}:${nameKey(requiredName)}`));
    const matches = sorted(matched.map(o => o.key));
    if (matches.length !== 1) return {warning: matches.length ? 'context-conflict' : 'owner-context'};
    evidence.push(matches);
  }
  if (system.classIdentifier && category === 'class') {
    const matched = owners.identifiers.get(`${rules}:class:${system.classIdentifier}`);
    const matches = matched ? sorted(matched.map(o => o.key)) : [];
    if (matches.length !== 1) return {warning: 'owner-context'};
    evidence.push(matches);
  }
  // Prerequisite identifiers can be class ownership evidence, but unrelated
  // feat prerequisites are constraints, not an owner inference.
  const items = system.prerequisites?.items;
  /** @type {string[]} */
  let prerequisites = [];
  if (items != null) {
    if (!(Array.isArray(items) || items instanceof Set)) return {warning: 'type-context'};
    const rawPrereqs = [];
    for (const value of items) {
      if (typeof value !== 'string') return {warning: 'type-context'};
      const trimmed = value.trim();
      if (trimmed) rawPrereqs.push(trimmed);
    }
    prerequisites = sorted(rawPrereqs);
    for (let i = 0; i < prerequisites.length; i++) {
      const prerequisite = prerequisites[i];
      const match = prerequisite.match(/^(class|subclass|race|background):([a-z][a-z0-9-]*)$/);
      if (match && expected.includes(match[1])) {
        const matched = owners.identifiers.get(`${rules}:${match[1]}:${match[2]}`);
        const matches = matched ? sorted(matched.map(o => o.key)) : [];
        if (matches.length !== 1) return {warning: 'owner-context'};
        evidence.push(matches);
      }
    }
  }
  /** @param {string} key */
  const resolveOwner = key => {
    const cached = owners.byKey?.get(key);
    if (cached) return cached;
    const [type, identifier, classIdentifier] = JSON.parse(key);
    return {type, identifier, classIdentifier};
  };
  let ownerKeys = evidence[0] ?? [];
  for (let i = 1; i < evidence.length; i++) {
    const value = evidence[i];
    if (arraysEqual(value, ownerKeys)) continue;
    // A class requirement corroborates its subclass grant without erasing the
    // more specific subclass identity. Multiple unrelated owners never bridge.
    if (ownerKeys.length !== 1 || value.length !== 1) return {warning: 'context-conflict'};
    const a = resolveOwner(ownerKeys[0]), b = resolveOwner(value[0]);
    const child = a.type === 'subclass' ? a : b.type === 'subclass' ? b : null;
    const parent = a.type === 'class' ? a : b.type === 'class' ? b : null;
    if (!child || !parent || child.classIdentifier !== parent.identifier) return {warning: 'context-conflict'};
    ownerKeys = [a.type === 'subclass' ? ownerKeys[0] : value[0]];
  }
  if (expected.length && !ownerKeys.length) return {warning: 'owner-context'};
  // Monster-specific features need a creature identity; a generic slug such
  // as "bite" cannot establish it. Explicit provenance is handled separately.
  if (category === 'monster') return {warning: 'owner-context'};
  /** @type {number | null} */
  let soleGrantLevel = null;
  if (grantOwners.length) {
    let conflict = false;
    for (let i = 0; i < grantOwners.length; i++) {
      const gl = grantOwners[i].level ?? null;
      if (gl == null) continue;
      if (featureLevel !== null) {
        if (gl === featureLevel) { soleGrantLevel = gl; break; }
      } else if (soleGrantLevel === null) {
        soleGrantLevel = gl;
      } else if (soleGrantLevel !== gl) {
        conflict = true;
      }
    }
    if (featureLevel !== null) {
      let hasAnyGrantLevel = false, hasMatch = false;
      for (let i = 0; i < grantOwners.length; i++) {
        const gl = grantOwners[i].level ?? null;
        if (gl != null) {
          hasAnyGrantLevel = true;
          if (gl === featureLevel) { hasMatch = true; break; }
        }
      }
      if (hasAnyGrantLevel && !hasMatch) return {warning: 'context-conflict'};
    } else if (conflict) {
      soleGrantLevel = null;
    }
  }
  const ownerList = new Array(ownerKeys.length);
  for (let i = 0; i < ownerKeys.length; i++) {
    const o = resolveOwner(ownerKeys[i]);
    ownerList[i] = {type: o.type, identifier: o.identifier, classIdentifier: o.classIdentifier};
  }
  const filteredPrereqs = prerequisites.length
    ? prerequisites.filter(p => !expected.includes(p.split(':')[0]) || !/^(class|subclass|race|background):[a-z][a-z0-9-]*$/.test(p))
    : [];
  return {context: {
    owners: ownerList,
    level: featureLevel ?? soleGrantLevel,
    prerequisites: filteredPrereqs,
    requirements: expected.length ? null : nameKey(requirements)
  }};
}

/** All registered dnd5e Item types use the identity policy; type-specific
 * constraints extend it rather than excluding whole known types. */
/**
 * @param {DescribedEntry} entry
 * @param {OwnerRegistry} owners
 * @param {CatalogPreparedEnvironment} environment
 * @returns {{ warning: ReviewReason } | { context: Record<string, unknown>; warning?: undefined }}
 */
export function itemContext(entry, owners, environment) {
  const {type, system} = entry;
  const declared = environment.system?.documentTypes?.Item;
  if (!ITEM_TYPE_SET.has(type) && !(declared && Object.hasOwn(declared, type))) return {warning: 'unknown-type'};
  const data = system.type;
  if (data != null && (typeof data !== 'object' || Array.isArray(data))) return {warning: 'type-context'};
  if ((data?.value != null && typeof data.value !== 'string')
    || (data?.subtype != null && typeof data.subtype !== 'string')
    || (data?.baseItem != null && typeof data.baseItem !== 'string')) return {warning: 'type-context'};
  const category = text(data?.value), subtype = text(data?.subtype), baseItem = text(data?.baseItem);
  if (categorical.has(type) && !category) return {warning: 'type-context'};
  /** @type {Record<string, unknown>} */
  const context = {category, subtype, baseItem};
  if (type === 'subclass') {
    if (!validIdentifier(system.classIdentifier)) return {warning: 'owner-context'};
    context.classIdentifier = system.classIdentifier;
  }
  if (type === 'feat') {
    const feature = featureContext(entry, owners, category);
    if (feature.warning !== undefined) return feature;
    Object.assign(context, feature.context);
  }
  if (physical.has(type)) {
    if ((system.rarity != null && typeof system.rarity !== 'string')
      || (system.magicalBonus != null && (typeof system.magicalBonus !== 'number' || !Number.isFinite(system.magicalBonus) || system.magicalBonus < 0))) return {warning: 'type-context'};
    context.rarity = text(system.rarity);
    context.magicalBonus = typeof system.magicalBonus === 'number' && Number.isFinite(system.magicalBonus) ? system.magicalBonus : null;
  }
  return {context};
}
