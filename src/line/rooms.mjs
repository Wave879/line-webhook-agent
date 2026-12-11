import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export function createRoomRegistry(file) {
  const rooms = new Map();
  const lookups = new Map();
  let inventory = null;
  let heartbeat = null;
  if (file) {
    try {
      for (const room of JSON.parse(readFileSync(file, 'utf8'))) rooms.set(room.id, room);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  function save() {
    if (!file) return;
    writeFileSync(file + '.tmp', JSON.stringify([...rooms.values()].map(
      ({ lastPollAt, pollError, ...room }) => room,
    ), null, 2), 'utf8');
    renameSync(file + '.tmp', file);
  }

  function register(account, item) {
    if (!/^sender:[0-9a-f]{24}$/.test(account) || !/^chat:[0-9a-f]{24}$/.test(item?.chatRef) ||
        typeof item.chatName !== 'string' || !item.chatName || !['direct', 'group'].includes(item.chatType)) return null;
    const id = account + '/' + item.chatRef;
    const room = rooms.get(id) ?? {
      id, account, chatRef: item.chatRef, name: item.chatName, kind: item.chatType,
      enabled: false, lastEventAt: null, newestMessageAt: null,
    };
    room.name = item.chatName;
    room.kind = item.chatType;
    if (item.lastMessageAt) room.lastActivity = item.lastMessageAt;
    rooms.set(id, room);
    return room;
  }

  return {
    snapshot() {
      return {
        inventory, heartbeat, lookups: [...lookups.values()],
        rooms: [...rooms.values()].filter(room => !inventory?.account || room.account === inventory.account),
      };
    },
    configure(change) {
      if (change?.action === 'find' && typeof change.name === 'string' && change.name.trim().length > 0 &&
          change.name.trim().length <= 200) {
        const name = change.name.trim();
        if (lookups.size >= 50 && !lookups.has(name)) {
          const completed = [...lookups.values()].find(item => item.status !== 'pending');
          if (!completed) return false;
          lookups.delete(completed.name);
        }
        lookups.delete(name);
        lookups.set(name, { name, status: 'pending' });
        return true;
      }
      if (change?.action === 'watch' && typeof change.enabled === 'boolean' && rooms.has(change.id)) {
        rooms.get(change.id).enabled = change.enabled;
        save();
        return true;
      }
      if (change?.action === 'watch-all' && typeof change.enabled === 'boolean') {
        for (const room of rooms.values()) {
          if (!inventory?.account || room.account === inventory.account) room.enabled = change.enabled;
        }
        save();
        return true;
      }
      return false;
    },
    update(body) {
      heartbeat = new Date().toISOString();
      if (body?.type === 'inventory' && Array.isArray(body.chats)) {
        inventory = {
          account: body.account, checkedAt: heartbeat, days: body.days, limit: 50,
          hasMore: !!body.hasMore, warnings: body.warnings ?? [], error: body.error ?? null,
        };
        for (const item of body.chats) register(body.account, item);
        save();
      }
      if (body?.type === 'lookup' && lookups.has(body.name) && Array.isArray(body.chats)) {
        const matches = body.chats.filter(item => item.existingChat);
        for (const item of matches) register(body.account, item);
        lookups.set(body.name, { name: body.name, status: body.error ? 'error' : matches.length ? 'found' : 'missing' });
        save();
      }
      if (body?.type === 'poll' && rooms.has(body.id)) {
        const room = rooms.get(body.id);
        room.lastPollAt = heartbeat;
        room.pollError = body.error || null;
      }
      if (body?.type === 'history' && rooms.has(body.id)) {
        const room = rooms.get(body.id);
        room.history = {
          status: body.status, from: body.from, to: body.to,
          count: body.count ?? 0, pages: body.pages ?? 0,
          nameEvidenceVersion: body.nameEvidenceVersion ?? 0,
          error: body.error ?? null, updatedAt: heartbeat,
        };
        save();
      }
      return {
        inventoryRequired: !inventory?.account || !!inventory.error,
        watchers: [...rooms.values()].filter(room => room.enabled && !inventory?.error && room.account === inventory?.account),
        lookups: [...lookups.values()].filter(item => item.status === 'pending').map(item => item.name),
      };
    },
    received(body, records) {
      const room = register(body.ownSenderRef, {
        chatRef: body.chatRef, chatName: body.chatName, chatType: body.chatIdentity?.kind,
      });
      if (!room || !records.length) return;
      const newest = Math.max(...records.map(record => record.time).filter(Number.isFinite), 0);
      if (!room.lastEventAt || newest > room.newestMessageAt) {
        room.lastEventAt = new Date().toISOString();
        room.newestMessageAt = newest;
        save();
      }
    },
  };
}
