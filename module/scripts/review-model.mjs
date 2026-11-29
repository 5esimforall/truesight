const sameMembers = (a, b) => {
  if (a.length !== b.length) return false;
  if (a.length <= 4) return a.every(id => b.includes(id));
  const bSet = new Set(b);
  return a.every(id => bSet.has(id));
};

export function reviewRows(view, preview = null) {
  const before = [...view.groups.values()];
  const entries = view.entries;
  if (!preview) {
    const rows = new Array(before.length);
    for (let i = 0; i < before.length; i++) {
      const group = before[i];
      rows[i] = {
        ...group,
        change: 'current',
        previous: [group],
        name: entries.get(group.members[0])?.names?.[0] ?? group.key
      };
    }
    for (const entry of entries.values()) {
      if (!entry.key) {
        rows.push({
          key: entry.uuid,
          name: entry.names?.[0] ?? entry.uuid,
          members: [entry.uuid],
          independent: true,
          reason: entry.reason,
          change: 'independent',
          previous: []
        });
      }
    }
    return rows;
  }

  const beforeByMember = new Map();
  for (let i = 0; i < before.length; i++) {
    const members = before[i].members;
    for (let j = 0; j < members.length; j++) {
      const id = members[j];
      let list = beforeByMember.get(id);
      if (!list) { list = []; beforeByMember.set(id, list); }
      list.push(i);
    }
  }

  const touchedBefore = new Uint8Array(before.length);
  const after = preview.groups;
  const rows = [];
  for (let i = 0; i < after.length; i++) {
    const group = after[i];
    const rawMembers = group.members;
    const members = new Array(rawMembers.length);
    let prevIndices = null;
    for (let j = 0; j < rawMembers.length; j++) {
      const id = rawMembers[j].uuid;
      members[j] = id;
      const hits = beforeByMember.get(id);
      if (hits) {
        for (let k = 0; k < hits.length; k++) {
          const bIdx = hits[k];
          touchedBefore[bIdx] = 1;
          if (!prevIndices) prevIndices = [bIdx];
          else if (!prevIndices.includes(bIdx)) prevIndices.push(bIdx);
        }
      }
    }
    let previous = [];
    let change = 'added';
    if (prevIndices) {
      if (prevIndices.length > 1) prevIndices.sort((a, b) => a - b);
      previous = new Array(prevIndices.length);
      let isUnchanged = false;
      for (let k = 0; k < prevIndices.length; k++) {
        const prevGroup = before[prevIndices[k]];
        previous[k] = prevGroup;
        if (!isUnchanged && sameMembers(prevGroup.members, members)) isUnchanged = true;
      }
      change = isUnchanged ? 'unchanged' : 'adjusted';
    }
    rows.push({
      ...group,
      members,
      change,
      previous,
      name: entries.get(members[0])?.names?.[0] ?? group.key
    });
  }

  for (let i = 0; i < before.length; i++) {
    if (!touchedBefore[i]) {
      const group = before[i];
      rows.push({
        ...group,
        change: 'removed',
        previous: [group],
        name: entries.get(group.members[0])?.names?.[0] ?? group.key
      });
    }
  }

  const independent = preview.independent;
  for (let i = 0; i < independent.length; i++) {
    const entry = independent[i];
    rows.push({
      key: entry.uuid,
      name: entries.get(entry.uuid)?.names?.[0] ?? entry.name ?? entry.uuid,
      members: [entry.uuid],
      independent: true,
      reason: entry.reason,
      change: 'independent',
      previous: []
    });
  }
  return rows;
}

function rowMatchesNeedle(row, view, needle, hasSpace) {
  if (row.name && row.name.toLocaleLowerCase().includes(needle)) return true;
  if (row.key && row.key.toLocaleLowerCase().includes(needle)) return true;
  const entries = view.entries;
  const members = row.members;
  for (let i = 0; i < members.length; i++) {
    const e = entries.get(members[i]);
    if (!e) continue;
    const names = e.names;
    if (names) {
      for (let j = 0; j < names.length; j++) {
        if (names[j] && names[j].toLocaleLowerCase().includes(needle)) return true;
      }
    }
    const id = e.evidence?.identifier;
    if (id && id.toLocaleLowerCase().includes(needle)) return true;
    const raw = e.evidence?.source?.raw;
    if (raw) {
      for (let j = 0; j < raw.length; j++) {
        const v = raw[j].value;
        if (v && v.toLocaleLowerCase().includes(needle)) return true;
      }
    }
  }
  if (!hasSpace) return false;
  const parts = [row.name, row.key];
  for (let i = 0; i < members.length; i++) {
    const e = entries.get(members[i]);
    if (!e) continue;
    if (e.names) for (const n of e.names) if (n) parts.push(n);
    if (e.evidence?.identifier) parts.push(e.evidence.identifier);
    if (e.evidence?.source?.raw) for (const r of e.evidence.source.raw) if (r.value) parts.push(r.value);
  }
  return parts.filter(Boolean).join(' ').toLocaleLowerCase().includes(needle);
}

export function filterReviewRows(rows, view, filter, query = '') {
  const needle = query.trim().toLocaleLowerCase();
  const hasSpace = needle.includes(' ');
  const isChanges = filter === 'changes';
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const match = filter === 'independent' ? row.independent
      : filter === 'excluded' ? (row.independent && row.reason === 'excluded')
      : !row.independent && (
        filter === 'all'
        || (isChanges && (row.change === 'added' || row.change === 'adjusted' || row.change === 'removed'))
        || (filter === 'risk' && row.risk)
        || filter === row.change
      );
    if (match && (!needle || rowMatchesNeedle(row, view, needle, hasSpace))) out.push(row);
  }
  return out;
}
