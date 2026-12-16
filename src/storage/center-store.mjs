import { createHash } from 'node:crypto';

export function createCenterStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS center_trace (
      seq INTEGER PRIMARY KEY, account TEXT NOT NULL, chat TEXT NOT NULL, eventId TEXT NOT NULL,
      stage TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, details TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS center_trace_event ON center_trace(account,chat,eventId,seq);
    CREATE TABLE IF NOT EXISTS center_files (
      account TEXT NOT NULL, chat TEXT NOT NULL, eventId TEXT NOT NULL, state TEXT NOT NULL,
      mime TEXT, bytes BLOB, checksum TEXT, updatedAt INTEGER NOT NULL,
      PRIMARY KEY(account,chat,eventId)
    );
  `);
  const addTrace=db.prepare('INSERT INTO center_trace(account,chat,eventId,stage,state,at,details) VALUES(?,?,?,?,?,?,?)');
  const fileRow=db.prepare('SELECT state,mime,length(bytes) AS size,checksum,updatedAt FROM center_files WHERE account=? AND chat=? AND eventId=?');
  const entries = ({account,chat,q='',from=0,to=Number.MAX_SAFE_INTEGER,type,limit=100}) => {
    const clauses=['account=?','chat=?','eventTime>=?','eventTime<=?'];
    const values=[account,chat,from,to];
    if(type==='media') clauses.push("json_extract(payload,'$.type') IN ('image','file','video','audio')");
    if(q) {
      clauses.push("(instr(lower(COALESCE(json_extract(payload,'$.content.text'),'')),lower(?))>0 OR instr(lower(COALESCE(json_extract(payload,'$.content.fileName'),'')),lower(?))>0)");
      values.push(q,q);
    }
    return db.prepare(`SELECT payload FROM events WHERE ${clauses.join(' AND ')} ORDER BY eventTime DESC,seq DESC LIMIT ?`)
      .all(...values,limit).map(row=>JSON.parse(row.payload));
  };
  return {
    trace(account,chat,eventId,stage,state='completed',details={}) {
      addTrace.run(account,chat,eventId,stage,state,Date.now(),JSON.stringify(details));
    },
    timeline(account,chat,eventId) {
      return db.prepare('SELECT stage,state,at,details FROM center_trace WHERE account=? AND chat=? AND eventId=? ORDER BY seq LIMIT 500')
        .all(account,chat,eventId).map(row=>({...row,details:JSON.parse(row.details)}));
    },
    search:entries,
    files(filters) {
      return entries({...filters,type:'media'}).map(row=>({...row,backup:fileRow.get(row.accountId,row.chat.id,row.id) ??
        {state:'pending',mime:null,size:null,checksum:null,updatedAt:null}}));
    },
    file(account,chat,eventId) {
      return db.prepare('SELECT state,mime,bytes,checksum FROM center_files WHERE account=? AND chat=? AND eventId=?')
        .get(account,chat,eventId);
    },
    saveFile(event,bytes,mime) {
      const checksum=createHash('sha256').update(bytes).digest('hex');
      db.prepare(`INSERT INTO center_files VALUES(?,?,?,'saved',?,?,?,?)
        ON CONFLICT(account,chat,eventId) DO UPDATE SET state='saved',mime=excluded.mime,
        bytes=excluded.bytes,checksum=excluded.checksum,updatedAt=excluded.updatedAt`)
        .run(event.accountId,event.chat.id,event.id,mime,bytes,checksum,Date.now());
      return {checksum,size:bytes.length};
    },
    missingFile(event,state) {
      db.prepare(`INSERT INTO center_files VALUES(?,?,?,?,NULL,NULL,NULL,?)
        ON CONFLICT(account,chat,eventId) DO UPDATE SET state=excluded.state,updatedAt=excluded.updatedAt
        WHERE center_files.state<>'saved'`).run(event.accountId,event.chat.id,event.id,state,Date.now());
    },
    pendingImages() {
      return db.prepare(`SELECT e.payload FROM events e LEFT JOIN center_files f
        ON f.account=e.account AND f.chat=e.chat AND f.eventId=e.eventId
        WHERE e.origin='line-desktop-mcp' AND json_extract(e.payload,'$.type')='image'
        AND (f.state IS NULL OR (f.state='unavailable' AND f.updatedAt<?))
        ORDER BY e.seq DESC LIMIT 1`).all(Date.now()-30*60_000).map(row=>JSON.parse(row.payload));
    },
    members(account,chat) {
      return db.prepare(`SELECT sender,COUNT(*) AS messages,MAX(eventTime) AS lastSeen FROM events
        WHERE account=? AND chat=? AND sender IS NOT NULL GROUP BY sender ORDER BY lastSeen DESC LIMIT 1000`)
        .all(account,chat).map(row=>{
          const payload=db.prepare('SELECT payload FROM events WHERE account=? AND chat=? AND sender=? ORDER BY eventTime DESC,seq DESC LIMIT 1')
            .get(account,chat,row.sender);
          return {...row,event:JSON.parse(payload.payload)};
        });
    },
    totals() {
      const scalar=sql=>db.prepare(sql).get().n;
      return {messages:scalar('SELECT count(*) AS n FROM events'),
        openTasks:scalar("SELECT count(*) AS n FROM secretary_items WHERE kind='task' AND json_extract(payload,'$.status')<>'done'"),
        meetings:scalar("SELECT count(*) AS n FROM secretary_items WHERE kind='meeting' AND json_extract(payload,'$.state')<>'cancelled'"),
        media:scalar("SELECT count(*) AS n FROM events WHERE json_extract(payload,'$.type') IN ('image','file','video','audio')"),
        saved:scalar("SELECT count(*) AS n FROM center_files WHERE state='saved'"),
        stages:scalar('SELECT count(*) AS n FROM center_trace'),
        lastMessageAt:db.prepare('SELECT max(eventTime) AS at FROM events').get().at};
    },
  };
}
