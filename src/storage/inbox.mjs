import { DatabaseSync } from 'node:sqlite';
import { createAgentStore } from '../agent/agent-store.mjs';
import { createSecretary } from '../agent/secretary.mjs';
import { createCenterStore } from './center-store.mjs';

export function createInbox(file = ':memory:', agentOptions) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY, dedup TEXT UNIQUE, origin TEXT NOT NULL,
      account TEXT, chat TEXT, eventId TEXT, sender TEXT,
      eventTime INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_by_time ON events (eventTime DESC, seq DESC);
    CREATE INDEX IF NOT EXISTS events_by_room ON events (account, chat, eventTime DESC, seq DESC);
    CREATE INDEX IF NOT EXISTS events_by_id ON events (account, chat, eventId);
    CREATE INDEX IF NOT EXISTS events_by_sender ON events (account, sender);
    CREATE TABLE IF NOT EXISTS sender_links (
      account TEXT NOT NULL, target TEXT NOT NULL, author TEXT NOT NULL,
      name TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY (account, target, author, name, source)
    );
  `);
  const insert = db.prepare(`INSERT OR IGNORE INTO events
    (dedup, origin, account, chat, eventId, sender, eventTime, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const global = db.prepare('SELECT seq, eventTime, payload FROM events ORDER BY eventTime DESC, seq DESC LIMIT ?');
  const byRoom = db.prepare(`SELECT seq, eventTime, payload FROM events
    WHERE account = ? AND chat = ? AND (eventTime < ? OR (eventTime = ? AND seq < ?))
    ORDER BY eventTime DESC, seq DESC LIMIT ?`);
  const byId = db.prepare("SELECT payload FROM events WHERE origin = 'line-desktop-mcp' AND account = ? AND chat = ? AND eventId = ?");
  const bySender = db.prepare("SELECT payload FROM events WHERE origin = 'line-desktop-mcp' AND account = ? AND sender = ? ORDER BY seq DESC LIMIT 1");
  const knownNames = db.prepare(`SELECT DISTINCT account, sender, json_extract(payload, '$.sender.name') AS name
    FROM events WHERE origin = 'line-desktop-mcp' AND json_extract(payload, '$.sender.name') IS NOT NULL`);
  const insertLink = db.prepare('INSERT OR IGNORE INTO sender_links (account,target,author,name,source) VALUES (?,?,?,?,?)');
  const knownLinks = db.prepare('SELECT account,target,author,name,source FROM sender_links');
  const countRoom = db.prepare('SELECT count(*) AS count FROM events WHERE account=? AND chat=?');
  const center = createCenterStore(db);
  const agent = agentOptions ? createAgentStore(db,{...agentOptions,center}) : null;
  const secretary = agent ? createSecretary(db,agentOptions.secretaryOptions) : null;
  const max = Number.MAX_SAFE_INTEGER;
  return {
    agent,
    secretary,
    center,
    count(account,chat) { return countRoom.get(account,chat).count; },
    save(records, { live = false } = {}) {
      db.exec('BEGIN IMMEDIATE');
      try {
        let count = 0;
        for (const { linkedNames, ...row } of records) {
          const id = row.id ?? null;
          const chat = row.chat.id ?? null;
          const account = row.accountId ?? null;
          const key = id ? JSON.stringify([row.origin, account, chat, id]) : null;
          const inserted = insert.run(key, row.origin, account, chat, id, row.sender.id ?? null,
            Number.isSafeInteger(row.time) ? row.time : -1, JSON.stringify(row)).changes;
          count += inserted;
          if (inserted && account && chat && id) {
            center.trace(account,chat,id,'received','completed',{delivery:live?'live':'history'});
            center.trace(account,chat,id,'stored');
          }
          if (inserted && live) agent?.enqueue(row, { live: true });
          if (account && row.sender.id) {
            for (const link of linkedNames ?? []) insertLink.run(account, link.target, row.sender.id, link.name, link.source);
          }
        }
        db.exec('COMMIT');
        return count;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    page({ account, chat, before, limit = 200 } = {}) {
      const [time, seq] = before ?? [max, max];
      const rows = account && chat ? byRoom.all(account, chat, time, time, seq, limit + 1) : global.all(limit + 1);
      const shown = rows.slice(0, limit);
      const last = shown.at(-1);
      return {
        events: shown.map(row => JSON.parse(row.payload)),
        next: last && rows.length > limit ? [last.eventTime, last.seq] : null,
      };
    },
    event(account, chat, id) {
      const found = byId.get(account, chat, id);
      return found ? JSON.parse(found.payload) : null;
    },
    sender(account, sender) {
      const found = bySender.get(account, sender);
      return found ? JSON.parse(found.payload) : null;
    },
    rememberedNames() {
      return knownNames.all().map(row => ({
        origin: 'line-desktop-mcp', accountId: row.account, sender: { id: row.sender, name: row.name },
      }));
    },
    rememberedLinks() {
      return knownLinks.all();
    },
    saveLinks(links) {
      db.exec('BEGIN');
      try {
        for (const item of links) insertLink.run(item.account, item.target, item.author, item.name, item.source);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() { db.close(); },
  };
}
