import { readFileSync, renameSync, writeFileSync } from 'node:fs';

function senderKey(record) {
  if (record.origin !== 'line-desktop-mcp' || !record.accountId || !record.sender.id) return null;
  return JSON.stringify([record.accountId, record.sender.id]);
}

function suppliedName(record) {
  return typeof record.sender.name === 'string' ? record.sender.name.trim() : '';
}

export function createSenderNames(file) {
  const known = new Map();
  const mentioned = new Map();
  const older = new Map();
  let aliases = new Map();
  if (file) {
    try {
      aliases = new Map(JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  function remember(key, name) {
    if (!known.has(key)) known.set(key, name);
    else if (known.get(key) !== name) known.set(key, null);
  }
  function singleLabel(labels) {
    return labels?.size === 1 ? labels.entries().next().value : null;
  }
  return {
    learn(records) {
      for (const record of records) {
        const key = senderKey(record);
        const name = suppliedName(record);
        if (!key || !name) continue;
        remember(key, name);
      }
    },
    learnLinks(links) {
      for (const { account, target, author, name, source } of links) {
        if (!account || !target || !author || target === author || !name) continue;
        const key = JSON.stringify([account, target]);
        if (source === 'profile') {
          remember(key, name);
          continue;
        }
        const evidence = source === 'mention' ? mentioned : source === 'history-mention' ? older : null;
        if (!evidence) continue;
        if (!evidence.has(key)) evidence.set(key, new Map());
        const labels = evidence.get(key);
        if (!labels.has(name)) labels.set(name, new Set());
        labels.get(name).add(author);
      }
    },
    display(record) {
      const key = senderKey(record);
      if (!key) return record;
      const alias = aliases.get(key);
      const observed = suppliedName(record) || known.get(key);
      const recent = mentioned.get(key);
      const candidate = !known.has(key) ? singleLabel(recent) : null;
      const linked = candidate?.[1].size >= 2 ? candidate[0] : null;
      const past = older.get(key);
      const oldCandidate = !known.has(key) && !linked ? singleLabel(past) : null;
      const historical = oldCandidate && (!recent ||
        (candidate?.[0] === oldCandidate[0] && recent.size === 1)) &&
        new Set([...oldCandidate[1], ...(candidate?.[1] ?? [])]).size >= 2 ? oldCandidate[0] : null;
      const name = alias || observed || linked || historical || null;
      const nameSource = alias ? 'alias' : observed ? 'line' : linked ? 'mention' : historical ? 'history-mention' : null;
      return { ...record, sender: { ...record.sender, name, nameSource } };
    },
    setAlias(record, alias) {
      const key = senderKey(record);
      if (!key || record.sender.own || typeof alias !== 'string' || alias.length > 80 ||
          /[\u0000-\u001f\u007f]/.test(alias)) return false;
      const updated = new Map(aliases);
      if (alias.trim()) updated.set(key, alias.trim());
      else updated.delete(key);
      if (file) {
        writeFileSync(file + '.tmp', JSON.stringify([...updated], null, 2), 'utf8');
        renameSync(file + '.tmp', file);
      }
      aliases = updated;
      return true;
    },
  };
}
