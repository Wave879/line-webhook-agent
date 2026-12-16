import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp,rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createWebhookServer } from '../server.mjs';
import { deliverAgentJob } from '../desktop-bridge.mjs';

const secret='secretary-test-fixture';
const roomAccount='sender:'+'1'.repeat(24), human='sender:'+'2'.repeat(24);
const group={ account:roomAccount,chat:'chat:'+'3'.repeat(24),name:'กลุ่มทดสอบ',kind:'group' };
const direct={ account:roomAccount,chat:'chat:'+'4'.repeat(24),name:'ส่วนตัวทดสอบ',kind:'direct' };
const id=number=>'message:'+number.toString(16).padStart(24,'0');
const moment=Date.parse('2026-09-10T03:00:00.000Z');
const min=60_000;

async function listen(server) {
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function close(server) { await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())); }
async function until(fn,check) {
  for(let attempt=0;attempt<80;attempt++){const result=await fn();if(check(result))return result;await delay(40);}
  assert.fail('Expected state did not appear');
}

test('เลขา LINE integration through signed webhook, scoped API, mock AI and external tools',async t=>{
  const work=await mkdtemp(join(tmpdir(),'line-secretary-tests-'));
  let now=moment, app, base;
  let task, meeting, outgoingId;
  const providerCalls=[],connectorCalls=[],driveCalls=[];
  let driveText='คำทดสอบไดรฟ์ DRIVE-01';
  const driveId='fixture_drive001';
  const downstream=createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const record=JSON.parse(Buffer.concat(chunks));
      connectorCalls.push({...record,key:req.headers['idempotency-key'],auth:req.headers.authorization});
      if(record.input.query==='offline'){res.writeHead(503).end();return;}
      if(record.input.title==='fixture-uncertain'){res.writeHead(200,{'content-type':'application/json'}).end('{"ok":true}');return;}
      const result={
        ocr:{text:'อ่านได้จากรูปทดสอบ'},
        transcribe:{text:'ถอดจากเสียงทดสอบ'},
        'extract-text':{text:'ข้อความใน PDF ทดสอบ'},
        'crm.lookup':{summary:'ลูกค้า Fixture อยู่สถานะเปิด',reference:'CRM-READ-1'},
        'crm.create':{ok:true,reference:'CRM-WRITE-1'},
        'calendar.availability':{free:true,summary:'ปฏิทินทดสอบว่าง'},
        'calendar.invite':{ok:true,reference:'INVITE-1'},
      }[record.action];
      if(!result){res.writeHead(400).end();return;}
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(result));
    }catch{res.writeHead(500).end();}
  });
  const downstreamUrl=await listen(downstream);
  const provider={
    available:{demo:true,n8n:true,openbot:true},
    async run(job,context){
      providerCalls.push({job,context});
      const memory=context.history.findLast(row=>row.input.startsWith('จำว่า '));
      return {answer:context.secretaryResult??(job.input==='จำอะไร' ? memory?.input.slice(5)||'ไม่มีความจำ' : 'ร่างทดสอบ '+job.input),
        citations:[],tools:[]};
    },
  };
  async function start() {
    app=createWebhookServer({desktopSecret:secret,roomsFile:join(work,'rooms.json'),inboxFile:join(work,'log.sqlite'),
      agentAllowSend:true,agentProviders:provider,agentNow:()=>now,desktopSince:moment,driveOptions:{
        env:{GOOGLE_DRIVE_CLIENT_ID:'test-id',GOOGLE_DRIVE_CLIENT_SECRET:'test-secret',GOOGLE_DRIVE_REFRESH_TOKEN:'test-refresh'},
        async request(input,options) {
          const url=new URL(input);
          driveCalls.push(url);
          if (url.host==='oauth2.googleapis.com') {
            assert.equal(options.body.get('grant_type'),'refresh_token');
            return Response.json({access_token:'fixture-access'});
          }
          assert.equal(options.headers.authorization,'Bearer fixture-access');
          assert.equal(url.host,'www.googleapis.com');
          if (url.pathname.endsWith('/about')) return Response.json({});
          if (url.pathname.endsWith('/export')) return new Response(driveText);
          if (url.pathname.endsWith('/fixture_denied1')) return new Response(null,{status:403});
          if (url.pathname.endsWith('/fixture_pdf0001')) return Response.json({name:'fixture.pdf',mimeType:'application/pdf'});
          return Response.json({name:'คู่มือ Drive',mimeType:'application/vnd.google-apps.document'});
        },
      },secretaryOptions:{
        env:{SECRETARY_TOOLS_URL:downstreamUrl,SECRETARY_MEDIA_URL:downstreamUrl,SECRETARY_ALLOW_WRITES:'1',
          SECRETARY_CONNECTOR_TOKEN:'fixture-only'},
      }});
    base=await listen(app);
  }
  const query=room=>new URLSearchParams({account:room.account,chat:room.chat});
  async function call(route,body,{signed=false,origin}={}){
    const serialized=body===undefined?undefined:JSON.stringify(body);
    const response=await fetch(base+route,{method:serialized===undefined?'GET':'POST',body:serialized,headers:{
      ...(serialized===undefined?{}:{'content-type':'application/json'}),
      ...(origin?{origin}:{}),...(signed?{'x-desktop-signature':createHmac('sha256',secret).update(serialized).digest('base64')}:{}),
    }});
    return {status:response.status,data:await response.json()};
  }
  const signed=(route,body)=>call(route,body,{signed:true});
  const secretary=(room,action,fields={})=>call('/api/secretary',{...room,action,...fields});
  const state=async room=>(await call('/api/secretary?'+query(room))).data;
  const ai=(room,action,fields={})=>call('/api/agent',{...room,action,...fields});
  const settings=(room,action,fields={})=>action?call('/api/agent/settings',{...room,action,...fields})
    :call('/api/agent/settings?'+query(room));
  const aiJobs=async room=>(await call('/api/agent?'+query(room))).data.jobs;
  const send=(room,sequence,text,opts={})=>signed('/webhook',{ownSenderRef:room.account,chatRef:room.chat,chatName:room.name,
    chatIdentity:{kind:room.kind},includeOwn:true,delivery:opts.live?'live':'history',messages:[{
      sourceRef:id(sequence),senderRef:opts.own?room.account:human,sender:opts.sender,sourceTimestamp:now,text,contentType:opts.kind??0,
      media:opts.media,mentions:opts.mentions,
    }]});
  const approveOptions={ role:'draft',connectorRead:true,connectorWrite:true,media:true };
  try {
    await start();
    assert.equal((await fetch(base+'/secretary')).status,200);
    assert.equal((await fetch(base+'/secretary-ui.js')).status,200);
    assert.equal((await signed('/rooms/bridge',{type:'inventory',account:roomAccount,chats:[group,direct].map(room=>({
      chatName:room.name,chatRef:room.chat,chatType:room.kind,
    }))})).status,200);
    for(const room of [group,direct]){
      assert.equal((await call('/rooms',{action:'watch',id:room.account+'/'+room.chat,enabled:true})).status,200);
      assert.equal((await ai(room,'policy',{mode:'draft',provider:'n8n',trigger:'command'})).status,200);
    }
    const previous=await signed('/webhook',{ownSenderRef:group.account,chatRef:group.chat,chatName:group.name,
      chatIdentity:{kind:group.kind},delivery:'history',messages:[{sourceRef:id(90),sourceTimestamp:moment-1,
        senderRef:human,text:'ข้อความก่อนเริ่มชุดใหม่',contentType:0}]});
    assert.equal(previous.status,200);
    assert.equal(previous.data.accepted,0);
    await t.test('ทุกหน้าหลักใช้เมนูเดียวกันและหน้า Log เปิดด้วยพารามิเตอร์ห้องได้',async()=>{
      const routes=['/overview','/','/library','/members','/chats','/secretary','/agent','/agent/settings','/settings','/mcp/config','/status','/architecture'];
      for (const path of [...routes,'/simulator']) {
        const response=await fetch(base+path+'?'+query(group));
        assert.equal(response.status,200,path);
        const page=await response.text();
        assert.match(page,/data-nav-path="\/"[^>]*>Webhook Log<\/a>/,path);
        if(path==='/') assert.match(page,/id="log-connection"/);
        if(path==='/architecture') {
          assert.equal((page.match(/data-diagram-node=/g)??[]).length,19);
          assert.match(page,/HippoRAG 2/);
          assert.match(page,/4 · ตอบกลับ LINE/);
          assert.match(page,/เข้าคิวส่ง · LINE Bridge/);
          assert.match(page,/ตอบกลับแชต LINE ห้องเดิม/);
        }
        assert.deepEqual([...page.matchAll(/data-nav-path="([^"]+)"/g)].map(match=>match[1]),routes);
        if(path!=='/simulator') assert.ok(page.includes(`data-nav-path="${path}" aria-current="page"`),path);
      }
      const work=await fetch(base+'/?view=work&'+query(group));
      assert.equal(work.status,200);
      const dashboard=await work.text();
      assert.match(dashboard,/data-center-view="work" aria-current="page"/);
      assert.match(dashboard,/id="calendar"/);
      assert.doesNotMatch(dashboard,/id="inbox-list"/);
    });
    await t.test('01 คัดเรื่องด่วน งาน คำถาม และตรวจ @mention',async()=>{
      await send(group,1,'ด่วน ช่วยดูงาน');
      await send(group,2,'ฝากทำรายงาน\nผู้รับผิดชอบ: พนักงานทดสอบ\nกำหนดส่ง: 2026-09-10T11:00:00+07:00');
      await send(group,3,'ประชุมกี่โมง',{mentions:[{memberRef:group.account,label:'@บัญชีทดสอบ'}]});
      await send(group,4,'รอตอบหรือไม่',{own:true});
      await send(direct,5,'ติดต่อเรื่องทดสอบได้ไหม');
      const inbox=(await state(group)).inbox;
      assert.deepEqual(new Set(inbox.entries.map(item=>item.priority)),new Set(['urgent','task','question']));
      assert.equal(inbox.entries.find(row=>row.eventId===id(3)).mentioned,true);
      assert.ok(inbox.entries.every(row=>row.eventId!==id(4)));
    });
    await t.test('02 ปิดเรื่องรอตอบและแยกห้อง',async()=>{
      assert.equal((await secretary(direct,'mark-handled',{eventId:id(1)})).status,404);
      assert.equal((await secretary(group,'mark-handled',{eventId:id(1)})).status,200);
      assert.ok((await state(group)).inbox.awaiting.every(row=>row.eventId!==id(1)));
      assert.equal((await state(direct)).inbox.awaiting.length,1);
    });
    await t.test('03 สรุปช่วงเวลาและไม่ดึงข้อความข้ามห้อง',async()=>{
      const report=(await secretary(group,'report',{from:now-500,to:now+1000})).data;
      assert.equal(report.total,4);
      assert.ok(report.highlights.some(row=>row.eventId===id(1)));
      assert.ok(report.highlights.every(row=>row.eventId!==id(5)));
      assert.equal((await secretary(group,'report',{from:'invalid',to:now+1000})).status,400);
    });
    await t.test('04 อ่านข้อความจากไฟล์ รูป PDF และเสียงผ่านตัวเชื่อม',async()=>{
      await send(group,6,null,{kind:99,media:{fileName:'fixture.txt'}});
      await send(group,7,null,{kind:1});
      await send(group,8,null,{kind:99,media:{mediaType:'audio'}});
      assert.equal((await secretary(group,'inspect-media',{eventId:id(6)})).data.fileName,'fixture.txt');
      const attached=(eventId,mime,contents,confirmExternal=false)=>secretary(group,'attach-media',{
        eventId,mime,base64:Buffer.from(contents).toString('base64'),confirmExternal,
      });
      assert.equal((await attached(id(6),'text/plain','เอกสาร UTF-8')).data.text,'เอกสาร UTF-8');
      assert.equal((await attached(id(7),'image/png','fixture',true)).status,403);
      assert.equal((await secretary(group,'set-policy',approveOptions)).status,200);
      assert.equal((await attached(id(7),'image/png','fixture')).status,400);
      assert.equal((await attached(id(7),'image/png','fixture',true)).data.text,'อ่านได้จากรูปทดสอบ');
      assert.equal((await attached(id(8),'audio/wav','fixture',true)).data.text,'ถอดจากเสียงทดสอบ');
      assert.equal((await attached(id(6),'application/pdf','fixture',true)).data.text,'ข้อความใน PDF ทดสอบ');
      assert.equal((await attached(id(8),'image/png','fixture',true)).status,400);
      assert.equal((await state(direct)).attachments.length,0);
    });
    await t.test('05 สร้างงานจากข้อความและแจ้งช่องที่ขาด',async()=>{
      const result=await secretary(group,'task',{eventId:id(2)});
      assert.equal(result.status,200);
      task=result.data;
      assert.equal(task.owner,'พนักงานทดสอบ');
      assert.equal(task.sourceId,id(2));
      assert.equal(task.dueAt,Date.parse('2026-09-10T11:00:00+07:00'));
      assert.equal((await secretary(group,'task',{eventId:id(2)})).status,409);
      const incomplete=await secretary(direct,'task',{title:'งานที่ยังไม่มีวันส่ง'});
      assert.deepEqual(incomplete.data.needs,['ผู้รับผิดชอบ','กำหนดส่ง']);
    });
    await t.test('06 จัดการสถานะงานและดูงานค้างของห้อง',async()=>{
      assert.equal((await secretary(direct,'update-task',{id:task.id,status:'done'})).status,404);
      assert.equal((await secretary(group,'update-task',{id:task.id,status:'waiting'})).data.status,'waiting');
      const edited=await secretary(group,'update-task',{
        id:task.id,title:'ตรวจรายงานฉบับแก้',owner:'นิด',dueAt:now+20*min,
      });
      assert.equal(edited.status,200);
      const updated=(await state(group)).tasks.find(row=>row.id===task.id);
      assert.deepEqual([updated.status,updated.title,updated.owner,updated.dueAt],
        ['waiting','ตรวจรายงานฉบับแก้','นิด',now+20*min]);
      assert.equal((await secretary(group,'update-task',{id:task.id,status:'invalid'})).status,400);
    });
    await t.test('07 เตือนตามเวลา เตือนซ้ำ และหยุดเมื่อปิดงาน',async()=>{
      const reminder=(await secretary(group,'reminder',{taskId:task.id,dueAt:now+min,repeatMinutes:60})).data;
      assert.equal((await state(group)).reminders[0].due,false);
      assert.equal((await secretary(group,'ack-reminder',{id:reminder.id,expectedDueAt:reminder.dueAt})).status,409);
      now+=2*min;
      assert.equal((await state(group)).reminders[0].due,true);
      const ack=(await secretary(group,'ack-reminder',{id:reminder.id,expectedDueAt:reminder.dueAt})).data;
      assert.equal(ack.dueAt,reminder.dueAt+60*min);
      assert.equal((await secretary(group,'ack-reminder',{id:reminder.id,expectedDueAt:reminder.dueAt})).status,409);
      assert.equal((await secretary(group,'update-task',{id:task.id,status:'done'})).data.status,'done');
      assert.equal((await state(group)).reminders.find(row=>row.id===reminder.id).state,'done');
    });
    await t.test('08 ตรวจเวลานัดชนและร่างคำเชิญ',async()=>{
      const start=now+60*min,end=start+20*min;
      const result=await secretary(group,'availability',{start,end,external:true});
      assert.equal(result.data.external.free,true);
      meeting=(await secretary(group,'meeting',{title:'คุยงานทดสอบ',start,end,attendees:'ผู้ทดสอบ',agenda:'ร่างเพื่อทดสอบ'})).data;
      assert.equal(meeting.state,'draft');
      assert.equal((await secretary(group,'meeting',{title:'นัดซ้ำ',start,end})).data.conflict,true);
      assert.equal((await secretary(direct,'availability',{start,end})).data.free,true);
    });
    await t.test('09 สรุปมติ งานเสร็จ และรายงานเมื่อถึงเวลา',async()=>{
      await send(group,9,'ตกลง อนุมัติแบบทดสอบ');
      const reminder=(await secretary(group,'reminder',{text:'รายงานวันนี้',kind:'report',dueAt:now,repeatMinutes:1440})).data;
      const daily=(await state(group)).reminders.find(row=>row.id===reminder.id).report;
      assert.equal(daily.taskCounts.done,1);
      assert.ok(daily.decisions.some(row=>row.eventId===id(9)));
    });
    await t.test('10 AI จำบริบทจากห้องเดิมและไม่ปนห้อง',async()=>{
      await send(group,10,'@Ai+m จำว่า ABC-123',{live:true});
      await send(group,11,'@Ai+m จำอะไร',{live:true});
      await send(direct,12,'@Ai+m จำอะไร',{live:true});
      const a=await until(()=>aiJobs(group),jobs=>jobs.some(row=>row.eventId===id(11)&&row.status==='draft'));
      const b=await until(()=>aiJobs(direct),jobs=>jobs.some(row=>row.eventId===id(12)&&row.status==='draft'));
      assert.match(a.find(row=>row.eventId===id(11)).answer,/ABC-123/);
      assert.doesNotMatch(b.find(row=>row.eventId===id(12)).answer,/ABC-123/);
    });
    await t.test('11 บันทึก ดู และลืมความจำเฉพาะห้อง',async()=>{
      await secretary(group,'remember',{key:'กำหนดส่ง',value:'วันพฤหัสบดี'});
      assert.equal((await state(group)).facts[0].value,'วันพฤหัสบดี');
      assert.equal((await state(direct)).facts.length,0);
      await send(group,13,'@Ai+m เลขา จำอะไร',{live:true});
      const jobs=await until(()=>aiJobs(group),rows=>rows.some(row=>row.eventId===id(13)&&row.status==='draft'));
      assert.match(jobs.find(row=>row.eventId===id(13)).answer,/วันพฤหัสบดี/);
      assert.equal((await secretary(direct,'forget',{id:'กำหนดส่ง'})).status,404);
      assert.equal((await secretary(group,'forget',{id:'กำหนดส่ง'})).status,200);
      assert.deepEqual((await state(group)).facts,[]);
    });
    await t.test('12 ค้นเอกสารและส่งแหล่งอ้างอิงแยกตามห้อง',async()=>{
      await ai(group,'add-document',{title:'คู่มือดาวเทียม',body:'ข้อมูลดาวเทียมเฉพาะกลุ่ม'});
      await ai(direct,'add-document',{title:'คู่มือดาวเทียมส่วนตัว',body:'ข้อมูลดาวเทียมส่วนตัว'});
      const docs=(await secretary(group,'search-knowledge',{query:'ดาวเทียม'})).data.documents;
      assert.deepEqual(docs.map(row=>row.title),['คู่มือดาวเทียม']);
    });
    await t.test('13 ให้ AI ร่างโทนลูกค้าและดูผลใน Log',async()=>{
      await send(group,14,'ช่วยตอบคำถามเรื่องดาวเทียม');
      assert.equal((await secretary(group,'agent-draft',{eventId:id(14),tone:'customer'})).status,200);
      const jobs=await until(()=>aiJobs(group),rows=>rows.some(row=>row.eventId===id(14)&&row.status==='draft'));
      const draft=jobs.find(row=>row.eventId===id(14));
      assert.match(draft.answer,/สุภาพสำหรับลูกค้า/);
      assert.deepEqual(providerCalls.find(row=>row.job.eventId===id(14)).context.documents.map(row=>row.title),['คู่มือดาวเทียม']);
      outgoingId=draft.id;
      const log=await call('/events?'+query(group));
      assert.equal(log.data.events.find(row=>row.id===id(14)).agent.status,'draft');
    });
    await t.test('14 อนุมัติส่งตามห้องและเรียกตัวส่งจำลองครั้งเดียว',async()=>{
      assert.equal((await secretary(direct,'approve-reply',{id:outgoingId})).status,403);
      assert.equal((await secretary(group,'approve-reply',{id:outgoingId})).status,200);
      const {data:{job}}=await signed('/api/agent/outbox',{action:'claim'});
      assert.equal(job.chat,group.chat);
      const status=await deliverAgentJob(job,async(name,args)=>{
        assert.equal(name,'send_message_auto');
        assert.equal(args.expectedChatRef,group.chat);
        return {status:'RECORDED_LOCAL',localRecordVerified:true};
      });
      assert.equal(status,'recorded');
      await signed('/api/agent/outbox',{action:'receipt',id:job.id,token:job.token,status});
      assert.equal((await signed('/api/agent/outbox',{action:'claim'})).data.job,null);
      assert.equal((await aiJobs(group)).find(row=>row.eventId===id(14)).status,'sent');
    });
    await t.test('15 เรียก Calendar / CRM และอนุมัติเขียนแบบกันซ้ำ',async()=>{
      assert.equal((await secretary(group,'tool',{name:'crm.lookup',input:{query:'fixture'}})).data.reference,'CRM-READ-1');
      const request=(await secretary(group,'propose-write',{name:'crm.create',input:{title:'รายการทดสอบ'}})).data;
      assert.equal(connectorCalls.filter(call=>call.action==='crm.create').length,0);
      assert.equal((await secretary(group,'approve-write',{id:request.id,expectedStatus:'pending'})).data.status,'recorded');
      assert.equal((await secretary(group,'approve-write',{id:request.id,expectedStatus:'pending'})).status,409);
      const writes=connectorCalls.filter(call=>call.action==='crm.create');
      assert.equal(writes.length,1);assert.equal(writes[0].key,request.id);assert.equal(writes[0].auth,'Bearer fixture-only');
      const invitation=(await secretary(group,'propose-write',{name:'calendar.invite',input:{meetingId:meeting.id}})).data;
      assert.equal((await secretary(group,'approve-write',{id:invitation.id,expectedStatus:'pending'})).data.reference,'INVITE-1');
      await send(group,15,'@Ai+m เลขา ค้น CRM fixture',{live:true});
      const jobs=await until(()=>aiJobs(group),rows=>rows.some(row=>row.eventId===id(15)&&row.status==='draft'));
      assert.deepEqual(jobs.find(row=>row.eventId===id(15)).tools,['crm.lookup']);
    });
    await t.test('16 สิทธิ์รายห้องและการกันคำขอจากหน้าเว็บอื่น',async()=>{
      assert.equal((await secretary(direct,'tool',{name:'crm.lookup',input:{query:'fixture'}})).status,403);
      assert.equal((await secretary(group,'tool',{name:'unlisted-tool',input:{}})).status,400);
      assert.equal((await secretary(group,'set-policy',{...approveOptions,role:'auto'})).status,403);
      assert.equal((await call('/api/secretary',{...group,action:'report'},{origin:'https://not-local.invalid'})).status,403);
      assert.equal((await call('/api/secretary?'+new URLSearchParams({account:'wrong',chat:group.chat}))).status,404);
    });
    await t.test('17 บันทึกผลเครื่องมือและงานใน Log ตามขอบเขตห้อง',async()=>{
      const abc=(await state(group)).audit;
      const dm=(await state(direct)).audit;
      assert.ok(abc.some(row=>row.action==='crm.lookup'));
      assert.ok(abc.some(row=>row.action==='reply-approved'));
      assert.ok(dm.every(row=>row.action!=='crm.lookup'&&row.action!=='reply-approved'));
    });
    await t.test('18 ส่งต่อคนเมื่อข้อมูลไม่พอและเมื่อ CRM ล้มเหลว',async()=>{
      assert.ok((await state(direct)).escalations.some(row=>row.reason.includes('กำหนดส่ง')));
      assert.equal((await secretary(group,'tool',{name:'crm.lookup',input:{query:'offline'}})).status,502);
      const escalated=(await state(group)).escalations.find(row=>row.reason.includes('crm.lookup'));
      assert.equal(escalated.state,'open');
      assert.equal((await secretary(group,'resolve-escalation',{id:escalated.id,resolution:'ตรวจเสร็จแล้ว'})).data.state,'resolved');
    });
    await t.test('ผลเขียน CRM ที่ยังยืนยันไม่ได้ไม่ถูกลองซ้ำ',async()=>{
      const proposed=(await secretary(group,'propose-write',{name:'crm.create',input:{title:'fixture-uncertain'}})).data;
      assert.equal((await secretary(group,'approve-write',{id:proposed.id,expectedStatus:'pending'})).status,502);
      const details=await state(group);
      assert.equal(details.requests.find(row=>row.id===proposed.id).status,'uncertain');
      assert.ok(details.escalations.some(row=>row.ref===proposed.id&&row.state==='open'));
      assert.equal((await secretary(group,'approve-write',{id:proposed.id,expectedStatus:'pending'})).status,409);
      assert.equal(connectorCalls.filter(row=>row.key===proposed.id).length,1);
    });
    await t.test('ตั้งค่า Agent แยกหน้าและแยกบริบทจากคลังเอกสารรายห้อง',async()=>{
      assert.match(await (await fetch(base+'/agent/settings')).text(),/Google Drive/);
      assert.equal((await fetch(base+'/agent-settings.js')).status,200);
      assert.equal((await call('/api/agent/settings',{...group,action:'background',body:'other origin'},{origin:'https://test.invalid'})).status,403);
      assert.equal((await settings(group,'background',{body:'ใช้คำว่าโครงการดาวเทียม'})).status,200);
      assert.equal((await settings(group,'background',{body:'x'.repeat(8001)})).status,400);
      assert.equal((await settings(direct)).data.background,'');
      await send(group,30,'@Ai+m ทดสอบบริบท',{live:true});
      await send(direct,31,'@Ai+m ทดสอบบริบท',{live:true});
      await until(()=>providerCalls,rows=>[30,31].every(seq=>rows.some(row=>row.job.eventId===id(seq))));
      assert.equal(providerCalls.find(row=>row.job.eventId===id(30)).context.background,'ใช้คำว่าโครงการดาวเทียม');
      assert.equal(providerCalls.find(row=>row.job.eventId===id(31)).context.background,undefined);
      assert.ok((await settings(group)).data.documents.every(doc=>doc.title!=='ใช้คำว่าโครงการดาวเทียม'));
    });
    await t.test('ค่า Calendar และงานที่บันทึกมีผลต่อห้องที่เลือก',async()=>{
      assert.equal((await settings(group,'set-work-settings',{defaultDueDays:-1})).status,400);
      assert.equal((await settings(group,'set-work-settings',{calendarId:'team@example.invalid',defaultOwner:'เลขาทดสอบ',defaultDueDays:0})).status,200);
      const next=(await secretary(group,'task',{title:'งานตั้งต้น'})).data;
      assert.equal(next.owner,'เลขาทดสอบ');
      assert.equal(next.dueAt,Date.parse('2026-09-10T23:59:00+07:00'));
      assert.equal((await secretary(direct,'task',{title:'งานส่วนตัว'})).data.dueAt,null);
      assert.equal((await secretary(group,'availability',{start:now,end:now+min,external:true})).status,200);
      assert.equal(connectorCalls.at(-1).input.calendarId,'team@example.invalid');
      const offered=(await secretary(group,'meeting',{title:'นัดใหม่',start:now+12*60*min,end:now+13*60*min,attendees:'tester@example.invalid'})).data;
      const invite=(await secretary(group,'propose-write',{name:'calendar.invite',input:{meetingId:offered.id}})).data;
      assert.equal(invite.args.calendarId,'team@example.invalid');
    });
    await t.test('Drive ตรวจสิทธิ์ นำเข้าไฟล์ที่เลือก อัปเดตซ้ำและค้นเฉพาะห้อง',async()=>{
      const file='https://docs.google.com/document/d/'+driveId+'/edit';
      assert.equal((await settings(group,'drive-import',{file})).status,403);
      assert.equal(driveCalls.length,0);
      await settings(group,'set-work-settings',{driveEnabled:true});
      assert.equal((await settings(group,'drive-test')).status,200);
      assert.equal((await settings(group,'drive-import',{file:'https://example.invalid/document/d/'+driveId})).status,400);
      assert.equal((await settings(group,'drive-import',{file:'fixture_denied1'})).status,422);
      assert.equal((await settings(group,'drive-import',{file:'fixture_pdf0001'})).status,422);
      const doc=await settings(group,'drive-import',{file});
      assert.equal(doc.status,201);
      driveText='คำทดสอบไดรฟ์ DRIVE-02';
      const updated=await settings(group,'drive-import',{file:driveId});
      assert.equal(updated.data.id,doc.data.id);
      assert.equal((await settings(group)).data.documents.filter(item=>item.id===doc.data.id).length,1);
      assert.ok((await secretary(group,'search-knowledge',{query:'คำทดสอบไดรฟ์'})).data.documents.some(item=>item.text.includes('DRIVE-02')));
      assert.equal((await secretary(direct,'search-knowledge',{query:'คำทดสอบไดรฟ์'})).data.documents.length,0);
      assert.equal((await settings(direct,'drive-import',{file})).status,403);
      assert.equal((await settings(group)).data.work.defaultOwner,'เลขาทดสอบ');
      await settings(group,'set-work-settings',{driveEnabled:false});
      assert.equal((await settings(group,'drive-test')).status,403);
    });
    await t.test('LINE มอบหมายงาน บันทึกนัด และสอบถามข้อมูลตามห้องในโหมดร่าง',async()=>{
      const draft=async(seq,room=group)=>{
        const rows=await until(()=>aiJobs(room),jobs=>jobs.some(job=>job.eventId===id(seq)&&job.status==='draft'));
        return rows.find(job=>job.eventId===id(seq));
      };
      await send(group,40,'@Ai+m เลขา มอบหมาย ส่งชุดเอกสาร | ทีมจัดซื้อ | 2026-09-11 16:30',{live:true,sender:'ผู้มอบหมายตัวอย่าง'});
      assert.match((await draft(40)).answer,/ผู้มอบหมาย ผู้มอบหมายตัวอย่าง/);
      const saved=(await state(group)).tasks.find(task=>task.sourceId===id(40));
      assert.deepEqual([saved.title,saved.assigner,saved.owner,saved.dueAt],
        ['ส่งชุดเอกสาร','ผู้มอบหมายตัวอย่าง','ทีมจัดซื้อ',Date.parse('2026-09-11T16:30:00+07:00')]);
      await send(group,41,'@Ai+m เลขา งานของ ทีมจัดซื้อ',{live:true});
      assert.match((await draft(41)).answer,/ส่งชุดเอกสาร/);
      await send(direct,42,'@Ai+m เลขา งานของ ทีมจัดซื้อ',{live:true});
      assert.doesNotMatch((await draft(42,direct)).answer,/ส่งชุดเอกสาร/);
      await send(group,43,'@Ai+m เลขา บันทึกนัด ประชุมตัวอย่าง | 2026-09-11 13:00 | 2026-09-11 13:30',{live:true});
      assert.match((await draft(43)).answer,/บันทึกนัด ประชุมตัวอย่าง/);
      await send(group,44,'@Ai+m เลขา นัดหมาย',{live:true});
      assert.match((await draft(44)).answer,/ประชุมตัวอย่าง/);
      await send(group,45,'@Ai+m เลขา บันทึกนัด วันที่ผิด | 2026-09-31 13:00 | 2026-09-31 13:30',{live:true});
      assert.match((await draft(45)).answer,/ไม่ถูกต้อง/);
      assert.ok(!(await state(group)).meetings.some(row=>row.sourceId===id(45)));
      await send(group,46,'@Ai+m เลขา มอบหมาย งานย้อนหลัง | ทีมจัดซื้อ | 2026-09-11 16:30');
      assert.equal((await ai(group,'draft',{eventId:id(46)})).status,202);
      await draft(46);
      assert.ok(!(await state(group)).tasks.some(row=>row.sourceId===id(46)));
    });
    await t.test('แท็กท้ายคำสั่งและแท็กอย่างเดียวเรียก OpenBot พร้อมผลจากระบบเลขา',async()=>{
      assert.equal((await ai(group,'policy',{provider:'openbot',mode:'draft',trigger:'command'})).status,200);
      await send(group,55,'เลขา มอบหมาย ส่งข้อมูลทดสอบ | ทีมบัญชี | 2026-09-11 16:30 @Ai+m',{live:true});
      await send(group,56,'@Ai+m',{live:true});
      await until(()=>aiJobs(group),jobs=>[55,56].every(seq=>jobs.some(job=>job.eventId===id(seq)&&job.status==='draft')));
      const saved=(await state(group)).tasks.find(task=>task.sourceId===id(55));
      assert.equal(saved.owner,'ทีมบัญชี');
      const command=providerCalls.find(call=>call.job.eventId===id(55));
      const standalone=providerCalls.find(call=>call.job.eventId===id(56));
      assert.equal(command.job.provider,'openbot');
      assert.match(command.context.secretaryResult,/บันทึกงาน ส่งข้อมูลทดสอบ/);
      assert.equal(standalone.job.provider,'openbot');
      assert.match(standalone.job.input,/ยังไม่ได้ระบุเรื่อง/);
    });
    await t.test('CEO FLOW แยกพอร์ต อ่านได้เฉพาะชื่อที่เผยแพร่ และเพิกถอนงานได้',async()=>{
      const front=await listen(app.publicWorkspace);
      const api=front+'/api/workspace';
      const toJson=async url=>(await fetch(url)).json();
      assert.deepEqual(await toJson(api),{boards:[]});
      for(const path of ['/events','/rooms','/chats','/agent','/agent/settings','/mcp/config','/api/mcp/config','/secretary','/api/agent','/api/secretary','/api/line-center/work','/navigation.js','/status','/api/status','/architecture']) {
        assert.equal((await fetch(front+path)).status,404,path);
      }
      for(const path of ['/webhook','/api/secretary','/api/workspace']) {
        assert.equal((await fetch(front+path,{method:'POST',body:'{}'})).status,405,path);
      }
      const publicPage=await (await fetch(front)).text();
      assert.doesNotMatch(publicPage,/Webhook Log|\/agent|\/api\/secretary/);
      const board=await settings(group,'set-public-board',{title:'บอร์ดงานที่เผยแพร่',enabled:true});
      assert.equal(board.status,200);
      const boardUrl=api+'?'+new URLSearchParams({board:board.data.publicId});
      assert.deepEqual(await toJson(api),{boards:[{id:board.data.publicId,title:'บอร์ดงานที่เผยแพร่'}]});
      assert.deepEqual((await toJson(boardUrl)).tasks,[]);
      const internal=(await secretary(group,'task',{title:'ข้อมูลหลังบ้านเท่านั้น',owner:'ผู้ดูแลหลังบ้าน',dueAt:now+min})).data;
      const centerApi=base+'/api/line-center/work';
      const dashboard=await toJson(centerApi+'?'+query(group));
      assert.equal(dashboard.title,group.name);
      assert.ok(dashboard.tasks.some(row=>row.title===internal.title&&row.assignee===internal.owner));
      assert.ok(!(await toJson(centerApi+'?'+query(direct))).tasks.some(row=>row.title===internal.title));
      assert.deepEqual((await toJson(boardUrl)).tasks,[]);
      assert.equal((await secretary(direct,'publish-task',{id:internal.id,title:'รายการข้ามห้อง'})).status,404);
      assert.equal((await secretary(group,'publish-task',{id:internal.id,title:'ส่งเอกสาร'})).status,200);
      assert.deepEqual(await toJson(boardUrl),{id:board.data.publicId,title:'บอร์ดงานที่เผยแพร่',meetings:[],tasks:[{
        title:'ส่งเอกสาร',dueAt:now+min,status:'open',
      }]});
      const internalMeeting=(await state(group)).meetings.find(item=>item.sourceId===id(43));
      await secretary(group,'publish-meeting',{id:internalMeeting.id,title:'นัดทีม'});
      await secretary(group,'publish-task',{id:internal.id,title:'ส่งเอกสาร',assigner:'ฝ่ายงาน',assignee:'ทีมเอกสาร'});
      const publicView=await toJson(boardUrl);
      assert.deepEqual(publicView.meetings,[{title:'นัดทีม',start:internalMeeting.start,end:internalMeeting.end}]);
      assert.deepEqual(publicView.tasks[0],{title:'ส่งเอกสาร',dueAt:now+min,status:'open',assigner:'ฝ่ายงาน',assignee:'ทีมเอกสาร'});
      await secretary(group,'unpublish-meeting',{id:internalMeeting.id});
      assert.deepEqual((await toJson(boardUrl)).meetings,[]);
      await secretary(group,'update-task',{id:internal.id,status:'done'});
      assert.equal((await toJson(boardUrl)).tasks[0].status,'done');
      const scoped=await fetch(base+'/workspace?'+query(group),{redirect:'manual'});
      assert.equal(scoped.status,303);
      assert.equal(scoped.headers.get('location'),front+'/?board='+board.data.publicId);
      const unshared=await fetch(base+'/workspace?'+query(direct),{redirect:'manual'});
      assert.equal(unshared.headers.get('location'),front+'/');
      await secretary(group,'unpublish-task',{id:internal.id});
      assert.deepEqual((await toJson(boardUrl)).tasks,[]);
      await settings(group,'set-public-board',{enabled:false});
      assert.equal((await fetch(boardUrl)).status,404);
      assert.deepEqual(await toJson(api),{boards:[]});
    });
    await t.test('ข้อมูลเลขาและสิทธิ์ยังอยู่หลังเปิด SQLite ใหม่',async()=>{
      await close(app);await delay(50);await start();
      const restored=await state(group);
      assert.ok(restored.tasks.some(row=>row.id===task.id&&row.status==='done'));
      assert.ok(restored.meetings.some(row=>row.id===meeting.id&&row.state==='confirmed'));
      assert.ok(restored.reminders.some(row=>row.kind==='report'));
      assert.ok(restored.audit.some(row=>row.action==='write-recorded'));
      assert.equal(restored.policy.connectorRead,true);
      const configured=(await settings(group)).data;
      assert.equal(configured.background,'ใช้คำว่าโครงการดาวเทียม');
      assert.equal(configured.work.calendarId,'team@example.invalid');
      assert.ok(configured.documents.some(doc=>doc.title==='คู่มือ Drive'));
    });
  } finally {
    if(app?.listening)await close(app);
    await close(downstream);await delay(50);
    await rm(work,{recursive:true,force:true});
  }
});
