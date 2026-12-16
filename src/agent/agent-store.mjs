import { createHash, randomUUID } from 'node:crypto';
import { defaultCallName, hasLeadingMention, mentionPrompt } from './agent-mention.mjs';

const activeForOrder = "'queued','processing'";
const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
const terms = text => new Set([...segmenter.segment(text.normalize('NFKC').toLowerCase())]
  .filter(part => part.isWordLike).map(part => part.segment));
export const validRoom = (account, chat) => /^sender:[a-f0-9]{24}$/.test(account) && /^chat:[a-f0-9]{24}$/.test(chat);
const scope = (account, chat) => JSON.stringify([account, chat]);
const outputSummary = job => ({
  id: job.id, account: job.account, chat: job.chat, eventId: job.eventId, roomName: job.roomName,
  provider: job.provider, status: job.status, attempts: job.attempts, answer: job.answer,
  citations: JSON.parse(job.citations), tools: JSON.parse(job.tools), error: job.error,
  aiDetails: job.aiDetails ? JSON.parse(job.aiDetails) : null, sendCode: job.sendCode,
  canRetry: job.retryable === 1 && ['failed','send_failed'].includes(job.status),
  createdAt: job.createdAt, updatedAt: job.updatedAt,
});

export function createAgentStore(db, { now = Date.now, allowSend = false, sendScope, center } = {}) {
  const canSend=(account,chat)=>allowSend&&(!sendScope||(account===sendScope.account&&chat===sendScope.chat));
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_policies (
      room TEXT PRIMARY KEY, mode TEXT NOT NULL, provider TEXT NOT NULL, trigger TEXT NOT NULL,
      version TEXT NOT NULL, enabledAt INTEGER NOT NULL, callName TEXT NOT NULL DEFAULT '${defaultCallName}'
    );
    CREATE TABLE IF NOT EXISTS agent_jobs (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, room TEXT NOT NULL, account TEXT NOT NULL,
      chat TEXT NOT NULL, roomName TEXT NOT NULL, kind TEXT NOT NULL, eventId TEXT NOT NULL,
      eventTime INTEGER NOT NULL, input TEXT NOT NULL, provider TEXT NOT NULL, version TEXT NOT NULL,
      forceDraft INTEGER NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, readyAt INTEGER NOT NULL,
      leaseUntil INTEGER, claimToken TEXT, answer TEXT, error TEXT,
      citations TEXT NOT NULL DEFAULT '[]', tools TEXT NOT NULL DEFAULT '[]', UNIQUE(room,eventId)
    );
    CREATE INDEX IF NOT EXISTS agent_jobs_status ON agent_jobs(status,readyAt,eventTime,seq);
    CREATE INDEX IF NOT EXISTS agent_jobs_room ON agent_jobs(room,eventTime,seq);
    CREATE TABLE IF NOT EXISTS agent_documents (
      id TEXT PRIMARY KEY, room TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_documents_room ON agent_documents(room,createdAt);
    CREATE TABLE IF NOT EXISTS agent_room_context (
      room TEXT PRIMARY KEY, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_sessions (
      room TEXT NOT NULL, provider TEXT NOT NULL, session TEXT NOT NULL, PRIMARY KEY(room,provider)
    );
  `);
  if(!db.prepare('PRAGMA table_info(agent_policies)').all().some(column=>column.name==='callName')) {
    db.exec(`ALTER TABLE agent_policies ADD COLUMN callName TEXT NOT NULL DEFAULT '${defaultCallName}'`);
  }
  const columns = new Set(db.prepare('PRAGMA table_info(agent_jobs)').all().map(column=>column.name));
  const diagnosticColumns = { aiDetails:'TEXT', sendCode:'TEXT', retryable:'INTEGER NOT NULL DEFAULT 0' };
  for (const [name,type] of Object.entries(diagnosticColumns)) {
    if (!columns.has(name)) db.exec(`ALTER TABLE agent_jobs ADD COLUMN ${name} ${type}`);
  }
  const query = sql => db.prepare(sql);
  const byId = query('SELECT * FROM agent_jobs WHERE id=?');
  const getPolicy = query('SELECT mode,provider,trigger,version,enabledAt,callName FROM agent_policies WHERE room=?');
  const jobForEvent = query(`SELECT id,status,provider,answer,error,sendCode,
    retryable=1 AND status IN ('failed','send_failed') AS canRetry FROM agent_jobs WHERE room=? AND eventId=?`);
  const defaultPolicy = { mode: 'off', provider: 'demo', trigger: 'command', version: '', enabledAt: 0, callName:defaultCallName };
  const policyFor = room => getPolicy.get(room) ?? defaultPolicy;
  const enqueue = query(`INSERT OR IGNORE INTO agent_jobs
    (id,room,account,chat,roomName,kind,eventId,eventTime,input,provider,version,forceDraft,status,createdAt,updatedAt,readyAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'queued',?,?,?)`);
  const inTransaction = operation => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const recover = () => {
    const time = now();
    query(`UPDATE agent_jobs SET status='send_unknown',error='send-lease-expired',claimToken=NULL,
      leaseUntil=NULL,updatedAt=? WHERE status='sending' AND leaseUntil<=?`).run(time,time);
    query(`UPDATE agent_jobs SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
      error='agent-lease-expired',claimToken=NULL,leaseUntil=NULL,updatedAt=?,readyAt=?
      WHERE status='processing' AND leaseUntil<=?`).run(time,time,time);
  };
  function retrieve(room,input) {
    const wanted = terms(input);
    return query('SELECT id,title,body FROM agent_documents WHERE room=? LIMIT 100').all(room)
      .flatMap(doc => {
        const titleScore = [...terms(doc.title)].filter(term => wanted.has(term)).length * 2;
        return doc.body.split(/\n{2,}/u).flatMap(part => part.match(/[\s\S]{1,900}/gu) ?? [])
          .map(text => ({ id:doc.id,title:doc.title,text,score:titleScore+[...terms(text)].filter(term=>wanted.has(term)).length }));
      }).filter(doc=>doc.score>0).sort((a,b)=>b.score-a.score).slice(0,4).map(({score,...doc})=>doc);
  }

  return {
    allowSend,canSend,
    getPolicy(account, chat) { return policyFor(scope(account,chat)); },
    configure(account, chat, change) {
      if (!validRoom(account,chat) || !['off','draft','auto'].includes(change.mode) ||
          !['command','all'].includes(change.trigger) || (change.mode === 'auto' && (!canSend(account,chat) || change.provider === 'demo'))) {
        throw new Error('invalid-policy');
      }
      const key = scope(account,chat);
      return inTransaction(() => {
        const current = policyFor(key);
        const callName=change.callName===undefined?current.callName:typeof change.callName==='string'?change.callName.trim():'';
        if(!callName||callName.length>80||/[\p{Cc}\p{Cf}@/:：,]/u.test(callName)||/^all$/iu.test(callName)) throw new Error('invalid-policy');
        if (current.mode === change.mode && current.provider === change.provider && current.trigger === change.trigger && current.callName===callName) return current;
        const time = now();
        const version = randomUUID();
        query(`INSERT INTO agent_policies(room,mode,provider,trigger,version,enabledAt,callName) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(room) DO UPDATE SET mode=excluded.mode,provider=excluded.provider,
          trigger=excluded.trigger,version=excluded.version,enabledAt=excluded.enabledAt,callName=excluded.callName`)
          .run(key,change.mode,change.provider,change.trigger,version,time,callName);
        query(`UPDATE agent_jobs SET status='cancelled',error='policy-changed',updatedAt=?
          WHERE room=? AND status IN ('queued','processing','draft','reply_queued')`).run(time,key);
        return policyFor(key);
      });
    },
    enqueue(record, { live = false, forceDraft = false, tone } = {}) {
      if ((!live && !forceDraft) || record.origin !== 'line-desktop-mcp' || record.type !== 'text' ||
          record.sender?.own || !/^sender:[a-f0-9]{24}$/.test(record.sender?.id) ||
          record.sender.id === record.accountId || !validRoom(record.accountId,record.chat?.id) ||
          !['direct','group'].includes(record.chat.kind) ||
          !/^message:[a-f0-9]{24}$/.test(record.id) || !Number.isSafeInteger(record.time)) return 0;
      const key = scope(record.accountId,record.chat.id);
      const policy = policyFor(key);
      const time = now();
      if (policy.mode === 'off' || (!forceDraft && (record.time < Math.max(policy.enabledAt,time - 300_000) ||
          record.time > time + 60_000))) return 0;
      const text = record.content.text?.trim();
      const requested = mentionPrompt(record,policy.callName);
      if(!forceDraft&&requested===null&&hasLeadingMention(record)) return 0;
      const input = requested==='' ? 'ผู้ใช้แท็กเรียกคุณโดยยังไม่ได้ระบุเรื่อง ตอบสั้น ๆ ว่าพร้อมช่วยและถามว่าต้องการให้ช่วยอะไร' : requested ?? text;
      if (!input || (!forceDraft && policy.trigger === 'command' && requested===null)) return 0;
      const styles={ internal:'สุภาพและตรงประเด็นสำหรับเพื่อนร่วมงาน',
        customer:'สุภาพสำหรับลูกค้า',executive:'สรุปสั้นสำหรับผู้บริหาร' };
      const question = forceDraft && Object.hasOwn(styles,tone)
        ? 'ช่วยร่างคำตอบในโทน'+styles[tone]+' จากข้อความนี้\n'+input : input;
      return enqueue.run(randomUUID(),key,record.accountId,record.chat.id,record.chat.name ?? '',
        record.chat.kind,record.id,record.time,question.slice(0,4000),policy.provider,policy.version,
        Number(forceDraft),time,time,time).changes;
    },
    jobs(account,chat) {
      return query('SELECT * FROM agent_jobs WHERE room=? ORDER BY seq DESC LIMIT 100').all(scope(account,chat)).map(outputSummary);
    },
    event(account,chat,id) { return jobForEvent.get(scope(account,chat),id); },
    status() {
      return Object.fromEntries(query('SELECT status,count(*) AS count FROM agent_jobs GROUP BY status').all().map(row => [row.status,row.count]));
    },
    lastSentAt() {
      return query("SELECT max(updatedAt) AS latest FROM agent_jobs WHERE status='sent'").get().latest;
    },
    lastOpenBot() {
      const row = query(`SELECT aiDetails,updatedAt FROM agent_jobs WHERE provider='openbot' AND aiDetails IS NOT NULL
        ORDER BY updatedAt DESC,seq DESC LIMIT 1`).get();
      return row ? {state:JSON.parse(row.aiDetails).state,updatedAt:row.updatedAt} : null;
    },
    claimAi() {
      return inTransaction(() => {
        recover();
        const time = now();
        const candidate = query(`SELECT j.* FROM agent_jobs j WHERE j.status='queued' AND j.readyAt<=?
          AND NOT EXISTS (SELECT 1 FROM agent_jobs before WHERE before.room=j.room
            AND before.status IN (${activeForOrder}) AND before.seq<>j.seq
            AND (before.status='processing' OR (before.eventTime,before.seq)<(j.eventTime,j.seq)))
          ORDER BY j.eventTime,j.seq LIMIT 1`).get(time);
        if (!candidate) return null;
        const token = randomUUID();
        query(`UPDATE agent_jobs SET status='processing',attempts=attempts+1,
          claimToken=?,leaseUntil=?,updatedAt=? WHERE seq=?`).run(token,time+420_000,time,candidate.seq);
        center?.trace(candidate.account,candidate.chat,candidate.eventId,'group-assistant','running',{attempt:candidate.attempts+1,provider:candidate.provider});
        return byId.get(candidate.id);
      });
    },
    context(job) {
      const history = query(`SELECT input,answer,status FROM agent_jobs WHERE room=? AND seq<>?
        AND (eventTime,seq)<(?,?) AND answer IS NOT NULL
        ORDER BY eventTime DESC,seq DESC LIMIT 12`).all(job.room,job.seq,job.eventTime,job.seq).reverse();
      const documents = retrieve(job.room,job.input);
      const wanted=terms(job.input);
      const messages=center?.search({account:job.account,chat:job.chat,limit:100}) ?? [];
      const historySources=messages.filter(row=>row.id!==job.eventId && !row.sender.own && row.time<=job.eventTime)
        .map(row=>({row,score:[...terms(row.content.text??row.content.fileName??'')].filter(term=>wanted.has(term)).length}))
        .filter(item=>item.score>0).sort((a,b)=>b.score-a.score).slice(0,3)
        .map(({row})=>({id:row.id,title:'ข้อความ '+new Date(row.time).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'}),
          text:(row.content.text??row.content.fileName??'').slice(0,900),eventId:row.id}));
      center?.trace(job.account,job.chat,job.eventId,'knowledge-agent','completed',
        {engine:'local-retrieval',sources:[...documents,...historySources].map(({id,title,eventId})=>({id,title,eventId})),searchedMessages:messages.length});
      const session = query('SELECT session FROM agent_sessions WHERE room=? AND provider=?').get(job.room,job.provider)?.session;
      const background = query('SELECT body FROM agent_room_context WHERE room=?').get(job.room)?.body;
      return { history, documents, messageReferences:historySources, session, background, conversationKey: createHash('sha256').update(job.room).digest('hex') };
    },
    background(account,chat) {
      return query('SELECT body FROM agent_room_context WHERE room=?').get(scope(account,chat))?.body ?? '';
    },
    setBackground(account,chat,body) {
      query(`INSERT INTO agent_room_context VALUES(?,?) ON CONFLICT(room) DO UPDATE SET body=excluded.body`)
        .run(scope(account,chat),body);
    },
    retrieve(account,chat,input) { return retrieve(scope(account,chat),input); },
    addDocument(account,chat,{title,body},driveFileId) {
      if (typeof title !== 'string' || !title.trim() || title.length > 140 || typeof body !== 'string' ||
          !body.trim() || body.length > 60_000) throw new Error('invalid-document');
      const room = scope(account,chat);
      const id = driveFileId ? 'drive-'+createHash('sha256').update(JSON.stringify([room,driveFileId])).digest('hex') : randomUUID();
      return inTransaction(() => {
        if (!query('SELECT 1 FROM agent_documents WHERE id=?').get(id) &&
            query('SELECT count(*) AS n FROM agent_documents WHERE room=?').get(room).n >= 100) throw new Error('document-limit');
        query(`INSERT INTO agent_documents VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE
          SET title=excluded.title,body=excluded.body,createdAt=excluded.createdAt`).run(id,room,title.trim(),body.trim(),now());
        return id;
      });
    },
    documents(account,chat) {
      return query('SELECT id,title,createdAt FROM agent_documents WHERE room=? ORDER BY createdAt DESC').all(scope(account,chat));
    },
    removeDocument(account,chat,id) {
      return query('DELETE FROM agent_documents WHERE room=? AND id=?').run(scope(account,chat),id).changes === 1;
    },
    finishAi(job,result) {
      return inTransaction(() => {
        const active = byId.get(job.id);
        const policy = policyFor(job.room);
        if (active?.status !== 'processing' || active.claimToken !== job.claimToken || policy.version !== job.version) return false;
        const target = policy.mode === 'auto' && canSend(job.account,job.chat) && !job.forceDraft && job.provider !== 'demo' ? 'reply_queued' : 'draft';
        query(`UPDATE agent_jobs SET status=?,answer=?,citations=?,tools=?,error=NULL,aiDetails=?,retryable=0,claimToken=NULL,leaseUntil=NULL,
          updatedAt=?,readyAt=? WHERE id=?`)
          .run(target,result.answer,JSON.stringify(result.citations),JSON.stringify(result.tools),
            result.details ? JSON.stringify(result.details) : null,now(),now(),job.id);
        if (result.session) query(`INSERT INTO agent_sessions VALUES (?,?,?)
          ON CONFLICT(room,provider) DO UPDATE SET session=excluded.session`).run(job.room,job.provider,result.session);
        center?.trace(job.account,job.chat,job.eventId,'answer','completed',{provider:job.provider,citations:result.citations,tools:result.tools});
        center?.trace(job.account,job.chat,job.eventId,'delivery',target);
        return true;
      });
    },
    failAi(job,code,retry,details) {
      const time = now();
      const canRetry = retry && job.attempts < 3;
      query(`UPDATE agent_jobs SET status=?,error=?,updatedAt=?,readyAt=?,aiDetails=?,retryable=?,claimToken=NULL,leaseUntil=NULL
        WHERE id=? AND claimToken=? AND status='processing'`)
        .run(canRetry ? 'queued' : 'failed',code,time,time+(canRetry ? 2000*job.attempts : 0),
          details ? JSON.stringify(details) : null,Number(details?.retrySafe === true),job.id,job.claimToken);
      center?.trace(job.account,job.chat,job.eventId,'answer',canRetry?'retrying':'failed',{code});
    },
    retry(id,account,chat,phase) {
      const key = scope(account,chat);
      const policy = policyFor(key);
      if (policy.mode === 'off' || (phase === 'send' && !canSend(account,chat))) return false;
      const from = phase === 'ai' ? 'failed' : 'send_failed';
      const to = phase === 'ai' ? 'queued' : 'reply_queued';
      const time = now();
      return query(`UPDATE agent_jobs SET status=?,error=NULL,retryable=0,updatedAt=?,readyAt=?
        WHERE id=? AND room=? AND version=? AND status=? AND retryable=1 AND provider<>'demo'
          AND ((?='ai' AND answer IS NULL) OR (?='send' AND answer IS NOT NULL))`)
        .run(to,time,time,id,key,policy.version,from,phase,phase).changes === 1;
    },
    approve(id,account,chat) {
      if (!canSend(account,chat)) return false;
      const key = scope(account,chat);
      const policy = policyFor(key);
      if (policy.mode === 'off') return false;
      const changed=query(`UPDATE agent_jobs SET status='reply_queued',updatedAt=?,readyAt=?
        WHERE id=? AND room=? AND version=? AND status='draft' AND provider<>'demo'`)
        .run(now(),now(),id,key,policy.version).changes === 1;
      if(changed){
        const job=byId.get(id);
        center?.trace(account,chat,job.eventId,'delivery','reply_queued',{approved:true});
      }
      return changed;
    },
    claimSend(isWatched) {
      if (!allowSend) return null;
      return inTransaction(() => {
        recover();
        const next = query(`SELECT j.* FROM agent_jobs j JOIN agent_policies p ON p.room=j.room
          WHERE j.status='reply_queued' AND j.readyAt<=? AND p.version=j.version AND p.mode<>'off' AND j.provider<>'demo'
          AND NOT EXISTS(SELECT 1 FROM agent_jobs earlier WHERE earlier.room=j.room
            AND (earlier.eventTime,earlier.seq)<(j.eventTime,j.seq) AND earlier.status IN ('reply_queued','sending','send_unknown'))
          ORDER BY j.eventTime,j.seq LIMIT 1`).get(now());
        if (!next) return null;
        if (!canSend(next.account,next.chat)) {
          query("UPDATE agent_jobs SET status='cancelled',error='send-room-not-authorized',updatedAt=? WHERE id=?").run(now(),next.id);
          return null;
        }
        if (!isWatched(next.account,next.chat,next.roomName,next.kind)) {
          query("UPDATE agent_jobs SET status='cancelled',error='room-no-longer-watched',updatedAt=? WHERE id=?").run(now(),next.id);
          return null;
        }
        const token = randomUUID();
        query(`UPDATE agent_jobs SET status='sending',claimToken=?,leaseUntil=?,updatedAt=? WHERE id=?`)
          .run(token,now()+360_000,now(),next.id);
        const { id,account,chat,roomName,kind,answer } = next;
        center?.trace(account,chat,next.eventId,'delivery','sending');
        return { id,account,chat,roomName,kind,answer,token };
      });
    },
    finishSend({id,token,status,code,provenUnsent}) {
      const outcomes = { recorded: ['sent',null], refused: ['send_failed','sender-refused'], unknown: ['send_unknown','sender-uncertain'],
        'waiting-draft': ['reply_queued','waiting-draft'], 'waiting-line': ['reply_queued','waiting-line'] };
      if (!Object.hasOwn(outcomes,status) || typeof id !== 'string' || typeof token !== 'string') return false;
      const outcome = outcomes[status];
      const time = now();
      const sendCode = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/u.test(code) ? code : null;
      const retryable = status==='refused' && provenUnsent===true && sendCode!==null;
      const changed = query(`UPDATE agent_jobs SET status=?,error=?,updatedAt=?,readyAt=?,sendCode=?,retryable=?,claimToken=NULL,leaseUntil=NULL
        WHERE id=? AND claimToken=? AND status='sending'`).run(...outcome,time,time+(outcome[0]==='reply_queued' ? 30_000 : 0),
          status==='recorded' ? null : sendCode,Number(retryable),id,token).changes === 1;
      if(changed) {
        const job=byId.get(id);
        center?.trace(job.account,job.chat,job.eventId,'delivery',outcome[0],{code:sendCode});
      }
      return changed;
    },
    resolveSend(id,account,chat,recorded) {
      if (typeof recorded !== 'boolean') return false;
      const changed=query(`UPDATE agent_jobs SET status=?,error=?,updatedAt=? WHERE id=? AND room=? AND status='send_unknown'`)
        .run(recorded ? 'sent' : 'send_failed',recorded ? null : 'operator-reviewed',now(),id,scope(account,chat)).changes === 1;
      if(changed){
        const job=byId.get(id);
        center?.trace(account,chat,job.eventId,'delivery',recorded?'sent':'send_failed',{reviewed:true});
      }
      return changed;
    },
  };
}
