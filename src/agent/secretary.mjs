import { randomUUID } from 'node:crypto';
import { mentionPrompt } from './agent-mention.mjs';

const dayMs = 86_400_000;
const minuteMs = 60_000;
const roles = ['observe','draft','auto'];
const tones = { internal:'ขออัปเดต', customer:'เรียนคุณลูกค้า', executive:'ขอรายงานความคืบหน้า' };
const limits = { media: 512 * 1024, texts: 200 };
const MIME = new Set(['text/plain','application/pdf','image/png','image/jpeg','audio/wav','audio/mpeg','audio/mp4','audio/ogg','audio/webm']);

export class SecretaryError extends Error {
  constructor(status,message) { super(message); this.status=status; }
}
const bad = message => { throw new SecretaryError(400,message); };
const missing = () => { throw new SecretaryError(404,'ไม่พบรายการในห้องนี้'); };
const conflict = message => { throw new SecretaryError(409,message); };
const restricted = message => { throw new SecretaryError(403,message); };

function text(value,limit,fallback='') {
  if (value == null) return fallback;
  if (typeof value !== 'string' || value.length>limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) bad('ข้อความไม่ถูกต้องหรือยาวเกินกำหนด');
  return value.trim() || fallback;
}

function requireText(value,limit) {
  const clean=text(value,limit);
  if (!clean) bad('กรุณาระบุข้อความที่จำเป็น');
  return clean;
}

function date(value,allowNull=false) {
  if (allowNull && (value == null || value === '')) return null;
  const timestamp=typeof value==='number' ? value : (
    typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN
  );
  if (!Number.isSafeInteger(timestamp) || timestamp<Date.UTC(2000,0,1) || timestamp>Date.UTC(2100,0,1)) bad('ระบุวันเวลาเป็น ISO พร้อมเขตเวลา');
  return timestamp;
}

const dayStart = time => Math.floor((time+7*60*minuteMs)/dayMs)*dayMs-7*60*minuteMs;
const scope = room => JSON.stringify([room.account,room.chat]);
const labelDate = timestamp => new Date(timestamp).toLocaleString('th-TH',{ timeZone:'Asia/Bangkok',hour12:false });
const clipped = (value,limit=240) => typeof value==='string' ? value.slice(0,limit) : '';

export function commandDate(value,reference=Date.now()) {
  const relative=/^(วันนี้|พรุ่งนี้|มะรืน|อาทิตย์นี้|จันทร์นี้|อังคารนี้|พุธนี้|พฤหัสนี้|ศุกร์นี้|เสาร์นี้)\s+(\d{1,2}):(\d{2})$/.exec(value??'');
  if(relative){
    const [,day,hour,minute]=relative;
    if(Number(hour)>23||Number(minute)>59)bad('เวลาไม่ถูกต้อง กรุณาระบุเวลา HH:mm');
    const weekdays=['อาทิตย์นี้','จันทร์นี้','อังคารนี้','พุธนี้','พฤหัสนี้','ศุกร์นี้','เสาร์นี้'];
    const currentDay=new Date(reference+7*60*minuteMs).getUTCDay();
    const days={วันนี้:0,พรุ่งนี้:1,มะรืน:2};
    const offset=Object.hasOwn(days,day)?days[day]:(weekdays.indexOf(day)-currentDay+7)%7;
    const target=dayStart(reference)+offset*dayMs+Number(hour)*60*minuteMs+Number(minute)*minuteMs;
    return date(target);
  }
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value??'')) bad('ระบุวันและเวลาให้ครบ เช่น พรุ่งนี้ 15:00 หรือ YYYY-MM-DD HH:mm');
  const timestamp=date(value.replace(' ','T')+'+07:00');
  if(new Date(timestamp+7*60*minuteMs).toISOString().slice(0,16)!==value.replace(' ','T')) bad('วันนัดหรือกำหนดส่งไม่ถูกต้อง');
  return timestamp;
}

export function classifySecretaryEvent(row) {
  const body=row.content?.text ?? '';
  if (row.sender?.own || typeof body!=='string') return 'notice';
  if (/ด่วน|ฉุกเฉิน|\burgent\b|\basap\b/iu.test(body)) return 'urgent';
  if (/มอบหมาย|ช่วยทำ|ฝากทำ|ช่วยส่ง|กำหนดส่ง|\bdue\b|\bdeadline\b/iu.test(body)) return 'task';
  if (row.mentionedAccount || /[?？]|หรือไม่|ไหม|มั้ย|หรือเปล่า|กี่โมง|เท่าไหร่/iu.test(body)) return 'question';
  return 'notice';
}

export function createSecretary(db,{now=Date.now,env=process.env,request=fetch,nameFor=row=>row.sender?.name}={}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS secretary_items (
      id TEXT NOT NULL, room TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, PRIMARY KEY(room,kind,id)
    );
    CREATE INDEX IF NOT EXISTS secretary_items_scope ON secretary_items(room,kind,updatedAt DESC);
    CREATE TABLE IF NOT EXISTS secretary_audit (
      seq INTEGER PRIMARY KEY, room TEXT NOT NULL, action TEXT NOT NULL, ref TEXT, result TEXT NOT NULL, time INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS secretary_audit_scope ON secretary_audit(room,seq DESC);
  `);
  const get=db.prepare('SELECT payload FROM secretary_items WHERE room=? AND kind=? AND id=?');
  const all=db.prepare('SELECT payload FROM secretary_items WHERE room=? AND kind=? ORDER BY updatedAt DESC LIMIT ?');
  const size=db.prepare('SELECT count(*) AS total FROM secretary_items WHERE room=? AND kind=?');
  const put=db.prepare(`INSERT INTO secretary_items VALUES(?,?,?,?,?,?)
    ON CONFLICT(room,kind,id) DO UPDATE SET payload=excluded.payload,updatedAt=excluded.updatedAt`);
  const del=db.prepare('DELETE FROM secretary_items WHERE room=? AND kind=? AND id=?');
  const audit=db.prepare('INSERT INTO secretary_audit(room,action,ref,result,time) VALUES(?,?,?,?,?)');
  const timeline=db.prepare('SELECT action,ref,result,time FROM secretary_audit WHERE room=? ORDER BY seq DESC LIMIT 60');
  const between=db.prepare(`SELECT payload FROM events WHERE account=? AND chat=? AND eventTime>=? AND eventTime<?
    ORDER BY eventTime DESC,seq DESC LIMIT ?`);
  const event=db.prepare(`SELECT payload FROM events WHERE account=? AND chat=? AND eventId=?
    AND origin='line-desktop-mcp' ORDER BY seq DESC LIMIT 1`);
  const outboundIssues=db.prepare(`SELECT id,status,error,updatedAt FROM agent_jobs
    WHERE account=? AND chat=? AND status IN ('failed','send_failed','send_unknown') ORDER BY seq DESC LIMIT 25`);
  const toolsUrl=env.SECRETARY_TOOLS_URL;
  const mediaUrl=env.SECRETARY_MEDIA_URL;
  const limitByKind={ fact:100, task:500, 'public-task':500, 'public-meeting':300, reminder:300, meeting:300, attachment:100, request:300, escalation:300, handled:5000 };

  function item(room,kind,id) {
    if (typeof id!=='string' || id.length>140) return null;
    const row=get.get(scope(room),kind,id);
    return row ? JSON.parse(row.payload) : null;
  }
  function items(room,kind) {
    return all.all(scope(room),kind,limitByKind[kind] ?? 300).map(row=>JSON.parse(row.payload));
  }
  function log(room,action,ref,result='ok') { audit.run(scope(room),action,ref ?? null,result,now()); }
  function save(room,kind,value,action) {
    const time=now();
    if (limitByKind[kind] && !item(room,kind,value.id) && size.get(scope(room),kind).total>=limitByKind[kind]) {
      conflict('ห้องนี้มีรายการเต็มแล้ว');
    }
    const next={ ...value, createdAt:value.createdAt ?? time, updatedAt:time };
    put.run(next.id,scope(room),kind,JSON.stringify(next),next.createdAt,time);
    if (action) log(room,action,next.id);
    return next;
  }
  function requireItem(room,kind,id) { return item(room,kind,id) ?? missing(); }
  function source(room,id) {
    if (typeof id!=='string' || id.length>140) return missing();
    const row=event.get(room.account,room.chat,id);
    return row ? JSON.parse(row.payload) : missing();
  }
  function events(room,from,to) {
    const rows=between.all(room.account,room.chat,from,to,limits.texts+1);
    return { truncated:rows.length>limits.texts, rows:rows.slice(0,limits.texts).map(row=>JSON.parse(row.payload)) };
  }
  function policy(room) {
    return item(room,'policy','room') ?? { id:'room',role:'observe',connectorRead:false,connectorWrite:false,media:false };
  }
  function settings(room) {
    const defaults=item(room,'settings','room');
    return {calendarId:defaults?.calendarId??'',defaultOwner:defaults?.defaultOwner??'',driveEnabled:defaults?.driveEnabled??false,
      defaultDueDays:defaults?.defaultDueDays??null,calendarConnected:!!toolsUrl};
  }
  function calendarTarget(room) {
    const {calendarId}=settings(room);
    return calendarId?{calendarId}:{};
  }
  function publicBoard(room) {
    return item(room,'publication','board') ?? null;
  }
  function publicTasks(room) {
    const labels=new Map(items(room,'public-task').map(row=>[row.id,row]));
    return items(room,'task').filter(task=>labels.has(task.id)).map(task=>{
      const label=labels.get(task.id);
      return {title:label.title,dueAt:task.dueAt,status:task.status,
        ...(label.assigner?{assigner:label.assigner}:{}),...(label.assignee?{assignee:label.assignee}:{})};
    });
  }
  function publicMeetings(room) {
    const labels=new Map(items(room,'public-meeting').map(row=>[row.id,row.title]));
    return items(room,'meeting').filter(meeting=>labels.has(meeting.id)&&meeting.state!=='cancelled')
      .map(meeting=>({title:labels.get(meeting.id),start:meeting.start,end:meeting.end}));
  }
  function workDashboard(room) {
    const tasks=items(room,'task').map(({id,sourceId,title,dueAt,status,assigner,owner})=>({id,sourceId,title,dueAt,status,assigner,assignee:owner}));
    const meetings=items(room,'meeting').filter(row=>row.state!=='cancelled').map(({title,start,end})=>({title,start,end}));
    return {tasks,meetings};
  }
  function summary(room,from,to) {
    const {rows,truncated}=events(room,from,to);
    const highlighted=rows.filter(row=>!row.sender?.own && classifySecretaryEvent(row)!=='notice');
    const decisions=rows.filter(row=>!row.sender?.own && /สรุปว่า|อนุมัติ|ตกลง|มติ|\bdecided\b|\bapproved\b/iu.test(row.content?.text ?? ''));
    const describe=row=>({eventId:row.id,time:row.time,sender:nameFor(row) ?? null,text:clipped(row.content?.text),priority:classifySecretaryEvent(row)});
    const tasks=items(room,'task');
    const reminderDue=items(room,'reminder').filter(row=>row.state==='scheduled' && row.dueAt<=now()).length;
    return { from,to,total:rows.length,truncated,highlights:highlighted.slice(0,15).map(describe),
      decisions:decisions.slice(0,12).map(describe),taskCounts:{
        done:tasks.filter(row=>row.status==='done'&&row.completedAt>=from&&row.completedAt<to).length,
        open:tasks.filter(row=>row.status!=='done').length,
        overdue:tasks.filter(row=>row.status!=='done'&&row.dueAt!=null&&row.dueAt<now()).length,
      },reminderDue };
  }
  function inbox(room) {
    const {rows,truncated}=events(room,now()-7*dayMs,now()+1);
    const entries=rows.filter(row=>row.id&&!row.sender?.own).map(row=>({
      eventId:row.id,time:row.time,sender:nameFor(row) ?? null,type:row.type,
      text:clipped(row.content?.text || row.content?.fileName),priority:classifySecretaryEvent(row),
      handled:!!item(room,'handled',row.id),mentioned:!!row.mentionedAccount,
    })).filter(row=>row.priority!=='notice'||row.type!=='text');
    return { entries,truncated,awaiting:entries.filter(row=>!row.handled&&
      (['urgent','task'].includes(row.priority)||row.mentioned||(room.kind==='direct'&&row.priority==='question'))) };
  }
  function overlapping(room,start,end) {
    return items(room,'meeting').filter(row=>row.state!=='cancelled'&&row.start<end&&row.end>start)
      .map(({id,title,start,end})=>({id,title,start,end}));
  }
  function raise(room,reason,ref) {
    const duplicate=items(room,'escalation').find(row=>row.reason===reason&&row.ref===ref&&row.state==='open');
    return duplicate ?? save(room,'escalation',{id:randomUUID(),reason,ref,state:'open'},'escalate');
  }
  async function connector(url,room,action,input,idempotencyKey) {
    if (!url) throw new SecretaryError(503,'ยังไม่ได้ตั้งค่าตัวเชื่อม');
    let response;
    try {
      const target=new URL(url);
      if (!['http:','https:'].includes(target.protocol)||target.username||target.password) throw Error('url');
      response=await request(target,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12_000),
        headers:{'content-type':'application/json',...(env.SECRETARY_CONNECTOR_TOKEN?{authorization:'Bearer '+env.SECRETARY_CONNECTOR_TOKEN}:{}),
          ...(idempotencyKey?{'idempotency-key':idempotencyKey}:{})},
        body:JSON.stringify({action,room:{account:room.account,chat:room.chat},input})});
    } catch {
      throw new SecretaryError(502,'ติดต่อระบบปลายทางไม่ได้');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new SecretaryError(502,'ระบบปลายทางปฏิเสธคำขอ');
    }
    try {
      const value=await response.json();
      if (!value || typeof value!=='object' || JSON.stringify(value).length>12000) throw Error('format');
      return value;
    } catch { throw new SecretaryError(502,'ผลจากตัวเชื่อมอ่านไม่ได้'); }
  }
  async function callTool(room,name,input) {
    const current=policy(room);
    if (!current.connectorRead) restricted('ห้องนี้ยังไม่อนุญาตเครื่องมือภายนอก');
    let args;
    if (name==='crm.lookup') args={ query:requireText(input?.query,160) };
    if (name==='calendar.availability') {
      const start=date(input?.start), end=date(input?.end);
      if (end<=start || end-start>7*dayMs) bad('ช่วงเวลาปฏิทินไม่ถูกต้อง');
      args={ start,end,attendees:text(input?.attendees,500),...calendarTarget(room) };
    }
    if (!args) bad('เครื่องมือนี้ไม่ได้อยู่ในรายการที่อนุญาต');
    try {
      const raw=await connector(toolsUrl,room,name,args);
      if (name==='calendar.availability' && typeof raw.free!=='boolean') throw new SecretaryError(502,'ตัวเชื่อมไม่ได้ระบุเวลาว่าง');
      if (name==='crm.lookup' && typeof raw.summary!=='string') throw new SecretaryError(502,'ตัวเชื่อม CRM ไม่ได้ระบุผลค้นหา');
      const result=name==='calendar.availability'
        ? { free:raw.free,summary:clipped(raw.summary,500) }
        : { summary:clipped(raw.summary,1600),reference:clipped(raw.reference,140) };
      log(room,name,null);
      return result;
    } catch (error) {
      log(room,name,null,'failed');
      raise(room,name+' ติดต่อไม่ได้',null);
      throw error;
    }
  }
  function propose(room,name,input) {
    if (!policy(room).connectorWrite) restricted('ห้องนี้ยังไม่อนุญาตให้ขอเปลี่ยนข้อมูล');
    let args;
    if (name==='crm.create') args={ title:requireText(input?.title,140), details:text(input?.details,2000) };
    if (name==='calendar.invite') {
      const planned=requireItem(room,'meeting',input?.meetingId);
      if (planned.state!=='draft') conflict('นัดนี้ไม่ได้อยู่ในสถานะร่าง');
      args={ meetingId:planned.id,title:planned.title,start:planned.start,end:planned.end,
        attendees:requireText(planned.attendees,500),agenda:planned.agenda,...calendarTarget(room) };
    }
    if (!args) bad('ไม่รองรับการเปลี่ยนข้อมูลนี้');
    return save(room,'request',{id:randomUUID(),name,args,status:'pending'},'propose-write');
  }

  async function approve(room,id,expectedStatus) {
    const current=policy(room);
    if (env.SECRETARY_ALLOW_WRITES!=='1'||!current.connectorWrite||!toolsUrl) restricted('ยังปิดการเขียนระบบภายนอก');
    const pending=requireItem(room,'request',id);
    if (expectedStatus!=='pending'||pending.status!=='pending') conflict('คำขอนี้ไม่อยู่ในสถานะรออนุมัติ');
    if (pending.name==='calendar.invite') {
      const meeting=requireItem(room,'meeting',pending.args.meetingId);
      if (meeting.state!=='draft') conflict('นัดนี้มีคำขอส่งที่ดำเนินการแล้วหรือรอตรวจผล');
      save(room,'meeting',{...meeting,state:'inviting'});
    }
    save(room,'request',{...pending,status:'running'},'approve-write');
    try {
      const result=await connector(toolsUrl,room,pending.name,pending.args,pending.id);
      if(result.ok!==true||typeof result.reference!=='string'||!result.reference.trim()) {
        throw new SecretaryError(502,'ปลายทางยังไม่ได้ยืนยันผลการบันทึก');
      }
      if (pending.name==='calendar.invite') {
        const meeting=requireItem(room,'meeting',pending.args.meetingId);
        save(room,'meeting',{...meeting,state:'confirmed'},'invite-confirmed');
      }
      return save(room,'request',{...pending,status:'recorded',reference:clipped(result.reference,140)},'write-recorded');
    } catch (error) {
      save(room,'request',{...pending,status:'uncertain'},'write-uncertain');
      if (pending.name==='calendar.invite') {
        const meeting=requireItem(room,'meeting',pending.args.meetingId);
        save(room,'meeting',{...meeting,state:'invite-uncertain'});
      }
      raise(room,'ตรวจผลการเปลี่ยนข้อมูลก่อนทำซ้ำ',pending.id);
      throw error;
    }
  }

  function snapshot(room) {
    // A restart during a remote write does not establish whether the destination applied it.
    for (const pending of items(room,'request').filter(row=>row.status==='running'&&row.updatedAt<now()-30_000)) {
      save(room,'request',{...pending,status:'uncertain'},'write-uncertain');
      if (pending.name==='calendar.invite') {
        const meeting=item(room,'meeting',pending.args.meetingId);
        if (meeting?.state==='inviting') save(room,'meeting',{...meeting,state:'invite-uncertain'});
      }
      raise(room,'ตรวจผลการเปลี่ยนข้อมูลหลังเริ่มระบบใหม่',pending.id);
    }
    return { policy:policy(room), connectors:{tools:!!toolsUrl,media:!!mediaUrl,
      writes:env.SECRETARY_ALLOW_WRITES==='1'},inbox:inbox(room),
      tasks:items(room,'task'),publicBoard:publicBoard(room),publicLabels:items(room,'public-task'),reminders:items(room,'reminder').map(row=>{
        const due=row.state==='scheduled'&&row.dueAt<=now();
        const from=dayStart(row.dueAt);
        return {...row,due,...(due&&row.kind==='report'?{report:summary(room,from,from+dayMs)}:{})};
      }),
      meetings:items(room,'meeting'),publicMeetingLabels:items(room,'public-meeting'),facts:items(room,'fact'),attachments:items(room,'attachment'),
      escalations:items(room,'escalation'),requests:items(room,'request'),audit:timeline.all(scope(room)),
      outboundIssues:outboundIssues.all(room.account,room.chat) };
  }

  function recall(room) {
    return items(room,'fact').slice(0,20).map(({key,value})=>({key,value}));
  }

  async function answer(room,input,job,callName) {
    const command=input.trim().replace(/^เลขา\s*/u,'');
    if (command.startsWith('มอบหมาย ')||command.startsWith('บันทึกนัด ')) {
      if(job?.forceDraft!==0||policy(room).role==='observe') return 'เปิดสิทธิ์เลขาของห้องและส่งคำสั่งจากข้อความใหม่เพื่อบันทึก';
      const record=source(room,job.eventId);
      if(!mentionPrompt(record,callName)?.startsWith('เลขา ')) return 'แท็ก @'+callName+' ในข้อความคำสั่ง เลขา เพื่อบันทึก';
      const [verb,...parts]=command.split(' ');
      const [title,second,third,...extra]=parts.join(' ').split('|').map(part=>part.trim());
      if(!title||!second||!third||extra.length) return verb==='มอบหมาย'
        ? 'ใช้ มอบหมาย ชื่องาน | ผู้รับผิดชอบ | YYYY-MM-DD HH:mm'
        : 'ใช้ บันทึกนัด ชื่อนัด | วันเวลาเริ่ม | วันเวลาจบ';
      try {
        if (verb==='มอบหมาย') {
          const existing=items(room,'task').find(task=>task.sourceId===job.eventId);
          const task=existing??await handle(room,{action:'task',eventId:job.eventId,title,owner:second,dueAt:commandDate(third,record.time)});
          return 'บันทึกงาน '+task.title+' · ผู้มอบหมาย '+(task.assigner||'ยังไม่ทราบชื่อ')+' · ผู้รับผิดชอบ '+task.owner+' · ส่ง '+labelDate(task.dueAt);
        }
        const existing=items(room,'meeting').find(meeting=>meeting.sourceId===job.eventId);
        const meeting=existing??await handle(room,{action:'meeting',eventId:job.eventId,title,start:commandDate(second,record.time),end:commandDate(third,record.time)});
        if(meeting.conflict) return 'ยังไม่ได้บันทึกนัด เพราะเวลาชนกับ '+meeting.clashes.map(row=>row.title).join(', ');
        return 'บันทึกนัด '+meeting.title+' · '+labelDate(meeting.start)+' ถึง '+labelDate(meeting.end);
      } catch(error) {
        if(error instanceof SecretaryError&&error.status<500) return error.message;
        throw error;
      }
    }
    if (command.startsWith('ค้น CRM ')) {
      const result=await callTool(room,'crm.lookup',{query:command.slice('ค้น CRM '.length)});
      return {answer:result.summary,tools:['crm.lookup']};
    }
    const list=(rows,render,empty)=>(rows.length ? rows.slice(0,12).map(render).join('\n') : empty);
    const taskLine=row=>row.title+' · ผู้มอบหมาย '+(row.assigner||'ยังไม่ทราบชื่อ')+' · ผู้รับผิดชอบ '+(row.owner||'รอระบุ')+
      (row.dueAt?' · ส่ง '+labelDate(row.dueAt):' · ยังไม่ระบุกำหนดส่ง');
    if(command.startsWith('งานของ ')) {
      const person=command.slice('งานของ '.length).trim().normalize('NFKC').toLowerCase();
      return list(items(room,'task').filter(row=>row.status!=='done'&&row.owner?.normalize('NFKC').toLowerCase()===person),taskLine,'ไม่พบงานค้างของผู้รับผิดชอบนี้ในห้อง');
    }
    switch(command) {
      case 'เรื่องรอตอบ': return list(inbox(room).awaiting,row=>row.text||row.type,'ไม่มีเรื่องรอตอบในช่วง 7 วันที่ตรวจ');
      case 'งานค้าง': return list(items(room,'task').filter(row=>row.status!=='done'),taskLine,'ไม่มีงานที่เปิดอยู่');
      case 'งานเกินกำหนด': return list(items(room,'task').filter(row=>row.status!=='done'&&row.dueAt!=null&&row.dueAt<now()),taskLine,'ไม่มีงานเกินกำหนด');
      case 'นัดหมาย': return list(items(room,'meeting').filter(row=>row.state!=='cancelled'&&row.end>=now()).sort((a,b)=>a.start-b.start),
        row=>row.title+' · '+labelDate(row.start)+' ถึง '+labelDate(row.end),'ไม่มีนัดหมายที่กำลังจะมาถึง');
      case 'เตือนอะไร': return list(items(room,'reminder').filter(row=>row.state==='scheduled'&&row.dueAt<=now()),
        row=>row.text,'ยังไม่มีเรื่องถึงเวลาเตือน');
      case 'จำอะไร': return list(recall(room),row=>row.key+' = '+row.value,'ยังไม่มีความจำที่บันทึกในห้องนี้');
      case 'สรุปวันนี้':
      case 'รายงานวันนี้': {
        const from=dayStart(now());
        const result=summary(room,from,from+dayMs);
        return 'วันนี้มี '+result.total+(result.truncated?' ข้อความล่าสุดที่ตรวจได้':' ข้อความ')+
          ' · งานเสร็จ '+result.taskCounts.done+' · งานค้าง '+result.taskCounts.open+' · เกินกำหนด '+result.taskCounts.overdue+
          '\n'+list(result.highlights,row=>row.text,'ไม่มีประเด็นที่ตรวจพบจากข้อความ')+
          (result.decisions.length?'\nมติที่ตรวจพบ\n'+list(result.decisions,row=>row.text,''):'');
      }
      default: return null;
    }
  }

  async function handle(room,data,agent) {
    switch(data.action) {
      case 'set-public-board': {
        if(typeof data.enabled!=='boolean') bad('เลือกสถานะการเผยแพร่');
        const previous=publicBoard(room);
        const title=data.enabled?requireText(data.title,100):text(data.title,100,previous?.title);
        return save(room,'publication',{id:'board',publicId:previous?.publicId??randomUUID(),title,enabled:data.enabled},'public-board-changed');
      }
      case 'publish-task': {
        const task=requireItem(room,'task',data.id);
        return save(room,'public-task',{id:task.id,title:requireText(data.title,140),assigner:text(data.assigner,120),
          assignee:text(data.assignee,120)},'task-published');
      }
      case 'publish-meeting': {
        const meeting=requireItem(room,'meeting',data.id);
        return save(room,'public-meeting',{id:meeting.id,title:requireText(data.title,140)},'meeting-published');
      }
      case 'unpublish-meeting': {
        requireItem(room,'meeting',data.id);
        del.run(scope(room),'public-meeting',data.id);
        log(room,'meeting-unpublished',data.id);
        return {ok:true};
      }
      case 'unpublish-task': {
        requireItem(room,'task',data.id);
        del.run(scope(room),'public-task',data.id);
        log(room,'task-unpublished',data.id);
        return {ok:true};
      }
      case 'set-work-settings': {
        const current=settings(room);
        const {calendarId=current.calendarId,defaultOwner=current.defaultOwner,defaultDueDays=current.defaultDueDays,
          driveEnabled=current.driveEnabled}=data;
        if(typeof calendarId!=='string'||calendarId.length>240||typeof defaultOwner!=='string'||defaultOwner.length>120||typeof driveEnabled!=='boolean'||
            (defaultDueDays!==null&&(!Number.isInteger(defaultDueDays)||defaultDueDays<0||defaultDueDays>365))) bad('ค่าเริ่มต้นไม่ถูกต้อง');
        save(room,'settings',{id:'room',calendarId:calendarId.trim(),defaultOwner:defaultOwner.trim(),defaultDueDays,driveEnabled},'work-settings-changed');
        return settings(room);
      }
      case 'set-policy': {
        if (!roles.includes(data.role) || !['connectorRead','connectorWrite','media'].every(key=>typeof data[key]==='boolean')) bad('นโยบายห้องไม่ถูกต้อง');
        const existing=agent.getPolicy(room.account,room.chat);
        if (data.role==='auto'&&(!agent.canSend(room.account,room.chat)||existing.mode!=='auto')) restricted('ให้เปิดโหมดส่งที่หน้า Agent ก่อน');
        return save(room,'policy',{id:'room',role:data.role,connectorRead:data.connectorRead,
          connectorWrite:data.connectorWrite,media:data.media},'role-changed');
      }
      case 'mark-handled': {
        const row=source(room,data.eventId);
        if (row.sender?.own) bad('รายการนี้เป็นข้อความของบัญชีเอง');
        return save(room,'handled',{id:row.id},'handled');
      }
      case 'report': {
        const from=data.from ? date(data.from) : dayStart(now());
        const to=data.to ? date(data.to) : from+dayMs;
        if (to<=from||to-from>31*dayMs) bad('ช่วงรายงานต้องไม่เกิน 31 วัน');
        return summary(room,from,to);
      }
      case 'task': {
        const row=data.eventId ? source(room,data.eventId) : null;
        const title=requireText(data.title || clipped(row?.content?.text,140),140);
        const body=row?.content?.text ?? '';
        const defaults=settings(room);
        const owner=text(data.owner,120) || clipped(/ผู้รับผิดชอบ\s*[:：]\s*([^\n;]+)/u.exec(body)?.[1],120).trim() || defaults.defaultOwner;
        const assigner=text(data.assigner,120) || (row?clipped(nameFor(row),120):'');
        const explicitDue=/กำหนดส่ง\s*[:：]\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2}))/u.exec(body)?.[1];
        const dueAt=date(data.dueAt||explicitDue,true) ?? (defaults.defaultDueDays===null ? null :
          dayStart(now())+(defaults.defaultDueDays+1)*dayMs-60_000);
        const prior=row ? items(room,'task').find(task=>task.sourceId===row.id&&task.title===title) : null;
        if (prior) conflict('มีงานจากข้อความนี้และชื่อเดียวกันแล้ว');
        const task=save(room,'task',{id:randomUUID(),title,assigner,owner,dueAt,sourceId:row?.id??null,status:'open',completedAt:null},'task-created');
        const needs=[owner?'':'ผู้รับผิดชอบ',dueAt?'':'กำหนดส่ง'].filter(Boolean);
        if (needs.length) raise(room,'งานขาดข้อมูล '+needs.join(' และ '),task.id);
        return {...task,needs};
      }
      case 'update-task': {
        const task=requireItem(room,'task',data.id);
        const status=data.status===undefined?task.status:data.status;
        if (!['open','waiting','done'].includes(status)) bad('สถานะงานไม่ถูกต้อง');
        const updated=save(room,'task',{...task,status,completedAt:status==='done'?task.completedAt??now():null,
          title:data.title===undefined?task.title:requireText(data.title,140),
          assigner:data.assigner===undefined?task.assigner:text(data.assigner,120),
          owner:data.owner===undefined?task.owner:text(data.owner,120),
          dueAt:data.dueAt===undefined?task.dueAt:date(data.dueAt,true)},'task-updated');
        if (updated.status==='done') for (const row of items(room,'reminder').filter(item=>item.taskId===task.id&&item.state==='scheduled')) {
          save(room,'reminder',{...row,state:'done'},'reminder-stopped-task-done');
        }
        return updated;
      }
      case 'reminder': {
        const task=data.taskId?requireItem(room,'task',data.taskId):null;
        const dueAt=date(data.dueAt);
        const repeat=Number(data.repeatMinutes ?? 0);
        if (!Number.isSafeInteger(repeat)||repeat<0||repeat>31*24*60) bad('รอบเตือนไม่ถูกต้อง');
        return save(room,'reminder',{id:randomUUID(),text:requireText(data.text||task?.title,300),taskId:task?.id??null,
          dueAt,repeat,kind:data.kind==='report'?'report':'reminder',state:'scheduled'},'reminder-created');
      }
      case 'ack-reminder': {
        const row=requireItem(room,'reminder',data.id);
        if (row.state!=='scheduled'||row.dueAt>now()||row.dueAt!==data.expectedDueAt) conflict('รายการนี้ยังไม่ถึงเวลาหรือถูกกดยืนยันแล้ว');
        const interval=row.repeat*minuteMs;
        const dueAt=interval ? row.dueAt+(Math.floor((now()-row.dueAt)/interval)+1)*interval : row.dueAt;
        return save(room,'reminder',{...row,dueAt,state:interval?'scheduled':'done'},'reminder-ack');
      }
      case 'meeting': {
        const sourceId=data.eventId?source(room,data.eventId).id:null;
        const start=date(data.start),end=date(data.end);
        if (end<=start||end-start>dayMs) bad('เวลาจบต้องอยู่หลังเวลาเริ่มและไม่เกินหนึ่งวัน');
        const clashes=overlapping(room,start,end);
        if (clashes.length) return { conflict:true,clashes };
        return save(room,'meeting',{id:randomUUID(),title:requireText(data.title,140),start,end,
          attendees:text(data.attendees,500),agenda:text(data.agenda,2000),state:'draft',sourceId},'meeting-drafted');
      }
      case 'availability': {
        const start=date(data.start),end=date(data.end);
        if (end<=start||end-start>7*dayMs) bad('ช่วงเวลาปฏิทินไม่ถูกต้อง');
        const local=overlapping(room,start,end);
        const remote=data.external===true ? await callTool(room,'calendar.availability',{start,end,attendees:data.attendees}) : null;
        return { free:!local.length&&(remote?.free??true),local,external:remote };
      }
      case 'remember': {
        const key=requireText(data.key,100),value=requireText(data.value,1200);
        return save(room,'fact',{...item(room,'fact',key),id:key,key,value},'fact-saved');
      }
      case 'forget':
        requireItem(room,'fact',data.id);
        del.run(scope(room),'fact',data.id); log(room,'fact-forgotten',data.id); return {ok:true};
      case 'search-knowledge':
        return { documents:agent.retrieve(room.account,room.chat,requireText(data.query,1600)) };
      case 'draft-text': {
        if (!Object.hasOwn(tones,data.tone)) bad('เลือกโทนข้อความ');
        const body=requireText(data.text,2000);
        return { text:tones[data.tone]+'\n'+body,tone:data.tone,readyToSend:false };
      }
      case 'agent-draft': {
        if(policy(room).role==='observe'||agent.getPolicy(room.account,room.chat).mode==='off') restricted('ห้องนี้ยังไม่เปิดทำร่าง');
        if (!Object.hasOwn(tones,data.tone)) bad('เลือกโทนข้อความ');
        const row=source(room,data.eventId);
        if (!agent.enqueue(row,{forceDraft:true,tone:data.tone})) conflict('ข้อความนี้มีงานแล้วหรือไม่ใช่ข้อความที่รองรับ');
        log(room,'agent-draft',row.id); return {ok:true};
      }
      case 'approve-reply':
        if (policy(room).role==='observe'||agent.getPolicy(room.account,room.chat).mode==='off') restricted('ยังไม่อนุญาตส่งในห้องนี้');
        if (!agent.approve(data.id,room.account,room.chat)) conflict('ร่างนี้ยังอนุมัติไม่ได้');
        log(room,'reply-approved',data.id); return {ok:true};
      case 'tool': return callTool(room,data.name,data.input);
      case 'propose-write': return propose(room,data.name,data.input);
      case 'approve-write': return approve(room,data.id,data.expectedStatus);
      case 'escalate': return raise(room,requireText(data.reason,240),data.ref?source(room,data.ref).id:null);
      case 'resolve-escalation': {
        const row=requireItem(room,'escalation',data.id);
        if(row.state!=='open') conflict('รายการนี้ถูกปิดแล้ว');
        return save(room,'escalation',{...row,state:'resolved',resolution:requireText(data.resolution,300)},'escalation-resolved');
      }
      case 'inspect-media': {
        const row=source(room,data.eventId);
        if (!['image','file','audio','video','sticker'].includes(row.type)) bad('ข้อความนี้ไม่มีสื่อที่รองรับ');
        return {eventId:row.id,type:row.type,fileName:row.content.fileName,state:row.content.mediaState,
          attachment:item(room,'attachment',row.id) };
      }
      case 'attach-media': {
        const row=source(room,data.eventId);
        const allowed = row.type==='image' ? ['image/png','image/jpeg'] : row.type==='audio'
          ? ['audio/wav','audio/mpeg','audio/mp4','audio/ogg','audio/webm'] : row.type==='file'
            ? ['text/plain','application/pdf'] : [];
        if (!MIME.has(data.mime)||!allowed.includes(data.mime)) bad('ชนิดสื่อไม่รองรับ');
        if (typeof data.base64!=='string'||data.base64.length>Math.ceil(limits.media/3)*4||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(data.base64)||data.base64.length%4!==0) bad('ไฟล์ใหญ่เกินไปหรืออ่านไม่ได้');
        const buffer=Buffer.from(data.base64,'base64');
        if (!buffer.length||buffer.length>limits.media||buffer.toString('base64')!==data.base64) bad('ไฟล์ใหญ่เกินไปหรืออ่านไม่ได้');
        let result;
        if(data.mime==='text/plain') {
          if(row.type!=='file') bad('ข้อความนี้ไม่ใช่ไฟล์ข้อความ');
          try { result=new TextDecoder('utf-8',{fatal:true}).decode(buffer); } catch { bad('ไฟล์ข้อความไม่ใช่ UTF-8'); }
        } else {
          if (!policy(room).media) restricted('ห้องนี้ยังไม่อนุญาตส่งไฟล์ไปตัวอ่านสื่อ');
          if (data.confirmExternal!==true) bad('ยืนยันการประมวลผลไฟล์ผ่านตัวเชื่อมก่อน');
          const action=data.mime.startsWith('audio/')?'transcribe':data.mime==='application/pdf'?'extract-text':'ocr';
          try {
            const output=await connector(mediaUrl,room,action,{mime:data.mime,base64:data.base64});
            result=output.text;
          } catch(error) {
            raise(room,'อ่านสื่อไม่สำเร็จ',row.id);
            throw error;
          }
        }
        if(typeof result!=='string'||!result.trim()) {
          raise(room,'ไม่พบข้อความที่อ่านได้จากสื่อ',row.id);
          throw new SecretaryError(422,'ไม่พบข้อความที่อ่านได้');
        }
        return save(room,'attachment',{id:row.id,type:row.type,mime:data.mime,text:result.trim().slice(0,10000)},'media-read');
      }
      default: bad('ไม่รองรับคำสั่งเลขานี้');
    }
  }
  return { snapshot,handle,policy,settings,publicBoard,publicTasks,publicMeetings,workDashboard,recall,answer };
}
