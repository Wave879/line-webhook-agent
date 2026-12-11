import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createWebhookServer } from '../server.mjs';
import { createProviders } from '../src/agent/agent-providers.mjs';
import { deliverAgentJob, parseAgentDelivery } from '../desktop-bridge.mjs';
import { readRuntimeEnv } from '../src/runtime-env.mjs';

const secret = 'agent-test-fixture';
const account = 'sender:' + 'a'.repeat(24);
const sender = 'sender:' + 'b'.repeat(24);
const group = { account,chat:'chat:'+'c'.repeat(24),name:'โครงการ ABC',kind:'group' };
const direct = { account,chat:'chat:'+'d'.repeat(24),name:'แชตทดสอบส่วนตัว',kind:'direct' };
const eventId = sequence => 'message:' + sequence.toString(16).padStart(24,'0');

test('runtime ENV reports invalid values without exposing credentials',()=>{
  assert.equal(readRuntimeEnv({}).port,3000);
  assert.throws(()=>readRuntimeEnv({PORT:'not-a-port'}),/PORT/);
  assert.throws(()=>readRuntimeEnv({PORT:'3038',WORKSPACE_PORT:'3038',LINE_DESKTOP_BRIDGE_SECRET:'fixture'}),/WORKSPACE_PORT/);
  assert.throws(()=>readRuntimeEnv({LINE_AGENT_ALLOW_SEND:'1'}),/LINE_AGENT_SEND_ROOM/);
  assert.throws(()=>readRuntimeEnv({OPENBOT_AGENT_BINDINGS:'bad-json-fixture'}),/^Error: OPENBOT_AGENT_BINDINGS must be valid JSON$/);
});

test('native OpenBot CLI adapter binds the room and passes input on stdin',async () => {
  const work = await mkdtemp(join(tmpdir(),'line-openbot-cli-'));
  try {
    const files = join(work,'OpenBot','automation');
    await mkdir(files,{ recursive:true });
    await writeFile(join(files,'url'),'fixture');
    await writeFile(join(files,'token'),'fixture');
    const cli = join(work,'openbot-fixture.mjs');
    await writeFile(cli, `
      import assert from 'node:assert/strict';
      const args=process.argv.slice(2);
      if(args[0]==='list') {
        assert.deepEqual(args,['list','--json']);
        process.stdout.write(JSON.stringify({ok:true,agents:[{id:'fixture-agent',name:'Fixture agent'}]}));
        process.exit(0);
      }
      assert.deepEqual(args,['run','fixture-agent','-','--id','fixture-job','--wait','--timeout','300s','--json']);
      const chunks=[];
      for await (const chunk of process.stdin) chunks.push(chunk);
      const packet=Buffer.concat(chunks);
      assert.ok(packet.length<=24_000);
      const body=JSON.parse(packet.toString().split('\\n').at(-1));
      if(body.question==='fixture refusal') {
        process.stdout.write(JSON.stringify({ok:false,error:'413 request body too large · private fixture data'}));
        process.exit(1);
      }
      assert.equal(body.question,'fixture-statement');
      assert.ok(body.previousTurns.length<=4);
      if(body.previousTurns.length){
        assert.match(body.previousTurns.at(-1).input,/^turn-11/);
        assert.equal(body.references.length,1);
      }
      process.stdout.write(JSON.stringify({ok:true,answer:'fixture-cli-answer',deliveryId:'fixture-delivery-id'}));
    `);
    const binding = { account:group.account,chat:group.chat,agent:'fixture-agent' };
    const providers = createProviders({ APPDATA:work, OPENBOT_CLI_PATH:cli,
      OPENBOT_AGENT_BINDINGS:JSON.stringify([binding]) });
    assert.equal(providers.available.openbot,true);
    assert.equal((await providers.openbotHealth()).state,'ready');
    const job = { id:'fixture-job',room:JSON.stringify([group.account,group.chat]),
      provider:'openbot',input:'fixture-statement' };
    const context = { documents:[],history:[],messageCount:0 };
    const result=await providers.run(job,context);
    assert.equal(result.answer,'fixture-cli-answer');
    assert.equal(result.details.deliveryId,'fixture-delivery-id');
    assert.ok(result.details.requestBytes>0);
    const longThai='ทดสอบข้อมูลยาว'.repeat(250);
    const longContext={...context,
      history:Array.from({length:12},(_,i)=>({input:'turn-'+i+' '+longThai, answer:longThai,status:'sent'})),
      documents:[{id:'fixture-reference',title:'fixture reference',text:longThai.slice(0,900)}]};
    assert.equal((await providers.run(job,longContext)).answer,'fixture-cli-answer');
    await assert.rejects(providers.run({...job,input:'fixture refusal'},context),error=>{
      assert.equal(error.code,'openbot-request-too-large');
      assert.equal(error.details.retrySafe,true);
      assert.ok(error.details.requestBytes>0);
      assert.doesNotMatch(JSON.stringify(error.details),/private fixture data/);
      return true;
    });
    await assert.rejects(providers.run({...job,room:JSON.stringify([direct.account,direct.chat])},context),
      { code:'openbot-room-not-bound' });
    assert.throws(()=>createProviders({ OPENBOT_CLI_PATH:cli,OPENBOT_AGENT_BINDINGS:JSON.stringify([
      binding,{...binding,chat:direct.chat},
    ]) }),/dedicated agent/);
  } finally {
    await rm(work,{ recursive:true,force:true });
  }
});

async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function endpoint(base,path,body,{signed=false,headers={}}={}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const response = await fetch(base+path,{ method: payload === undefined ? 'GET' : 'POST',body:payload,
    headers: { ...(payload === undefined ? {} : {'content-type':'application/json'}),
      ...(signed ? {'x-desktop-signature':createHmac('sha256',secret).update(payload).digest('base64')} : {}), ...headers } });
  return { status:response.status, data:await response.json() };
}

async function waitFor(read,condition) {
  for (let attempt=0;attempt<100;attempt++) {
    const value = await read();
    if (condition(value)) return value;
    await delay(75);
  }
  assert.fail('waitFor: job did not reach expected state');
}

function message(room,seq,text,time,{own=false,kind=0,delivery='live',media,mentions}={}) {
  return { ownSenderRef:room.account,chatRef:room.chat,chatName:room.name,chatIdentity:{ kind:room.kind },
    includeOwn:true,delivery,messages:[{ sourceRef:eventId(seq),senderRef:own?room.account:sender,
      sourceTimestamp:time,text,contentType:kind,media,mentions }] };
}

test('Desktop webhook, room context, every adapter, persistence and protected sending',async () => {
  const work = await mkdtemp(join(tmpdir(),'line-agent-test-'));
  let now = Date.now();
  const incoming = [];
  const vendor = createServer(async (req,res) => {
    try {
      const chunks=[];
      for await (const chunk of req) chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks));
      incoming.push({ path:req.url,body,auth:req.headers.authorization });
      let result;
      if (req.url === '/n8n' || req.url === '/openbot') {
        result={ answer: req.url+' test answer',
          citations:body.documents.map(doc=>doc.id),tools:['room_message_count'] };
      }
      if (req.url === '/dify') result={ answer:'Dify test answer',conversation_id:'fixture-session',
        metadata:{retriever_resources:[{document_name:'Dify fixture document'}]} };
      if (req.url === '/openai') {
        result = body.input.some(item=>item.type==='function_call_output')
          ? { output:[{type:'message',content:[{type:'output_text',text:'OpenAI test answer'}]}] }
          : { output:[{type:'function_call',name:'room_message_count',arguments:'{}',call_id:'fixture-call'}] };
      }
      if (req.url === '/ollama') {
        result = body.messages.some(item=>item.role==='tool')
          ? {message:{content:'Ollama test answer'}}
          : {message:{role:'assistant',tool_calls:[{function:{name:'room_message_count',arguments:{}}}]}};
      }
      if (!result) { res.writeHead(404).end(); return; }
      res.writeHead(200,{'content-type':'application/json'});
      res.end(JSON.stringify(result));
    } catch { res.writeHead(500).end(); }
  });
  const url = await listen(vendor);
  const providers = createProviders({
    OPENBOT_AGENT_URL:url+'/openbot',OPENBOT_AGENT_TOKEN:'fixture-token',
    N8N_AGENT_URL:url+'/n8n',N8N_AGENT_TOKEN:'fixture-token',DIFY_AGENT_URL:url+'/dify',DIFY_API_KEY:'fixture-key',
    LINE_AGENT_OPENAI_URL:url+'/openai',LINE_AGENT_OPENAI_KEY:'fixture-key',LINE_AGENT_OPENAI_MODEL:'fixture',
    LINE_AGENT_OLLAMA_URL:url+'/ollama',LINE_AGENT_OLLAMA_MODEL:'fixture',
  });
  let recoverableAiFailure = true;
  const originalRun = providers.run;
  providers.run = (job,...args) => {
    if (job.input==='fixture retry AI' && recoverableAiFailure) {
      recoverableAiFailure=false;
      throw Object.assign(new Error('fixture provider refusal'), {code:'openbot-request-too-large',
        details:{requestBytes:32000,state:'request-too-large',retrySafe:true}});
    }
    return originalRun(job,...args);
  };
  let server;
  let base;
  async function start(allowSend) {
    server=createWebhookServer({ desktopSecret:secret, roomsFile:join(work,'rooms.json'),inboxFile:join(work,'inbox.sqlite'),
      agentAllowSend:allowSend, agentSendScope:{account,chat:group.chat}, agentProviders:providers,agentNow:()=>now });
    base=await listen(server);
  }
  const call=(path,body,options)=>endpoint(base,path,body,options);
  const signed=(path,body)=>call(path,body,{signed:true});
  const configure=(room,fields)=>call('/api/agent',{account,chat:room.chat,...fields});
  const read=async room=>(await call('/api/agent?'+new URLSearchParams({account,chat:room.chat}))).data;
  const policy=(room,mode='draft',provider='demo',trigger='command')=>configure(room,{action:'policy',mode,provider,trigger});
  const push=(room,seq,text,settings)=>signed('/webhook',message(room,seq,text,now,settings));
  const jobStatus=(room,id,status)=>waitFor(async()=> (await read(room)).jobs.find(job=>job.eventId===eventId(id)),job=>job?.status===status);
  const register=async room=>{
    assert.equal((await signed('/rooms/bridge',{type:'inventory',account,chats:[
      {chatName:room.name,chatRef:room.chat,chatType:room.kind}]})).status,200);
    assert.equal((await call('/rooms',{action:'watch',id:account+'/'+room.chat,enabled:true})).status,200);
  };
  async function close() {
    if (!server?.listening) return;
    await new Promise(resolve=>server.close(resolve));
    await delay(30);
  }

  try {
    await start(false);
    assert.equal((await fetch(base+'/agent')).status,200);
    assert.equal((await fetch(base+'/fonts/PixelifySans.ttf')).status,200);
    await register(group); await register(direct);
    assert.equal((await policy(group,'auto','n8n')).status,400);
    assert.equal((await policy(group)).status,200);
    assert.equal((await policy(direct)).status,200);
    assert.equal((await call('/api/agent',{account,chat:group.chat,action:'policy'},{headers:{origin:'https://other.invalid'}})).status,403);
    assert.equal((await call('/webhook',message(group,1,'@Ai+m ignored',now))).status,401);
    assert.equal((await push(group,1,'ordinary')).data.accepted,1);
    assert.equal((await push(group,2,'@Ai+m own',{own:true})).status,200);
    assert.equal((await push(group,3,'@Ai+m history',{delivery:'history'})).status,200);
    assert.equal((await push(group,4,null,{kind:99,media:{fileName:'sample.pdf'}})).status,200);
    await push(group,40,'/ai legacy');
    await push(group,41,'@Aiiim false match');
    await push(group,43,'@Ai+m ทดสอบ',{mentions:[{label:'@Ai+m',memberRef:sender,startUtf16:0,endUtf16:5}]});
    await push(group,44,'@All ทดสอบ',{mentions:[{label:'@All',startUtf16:0,endUtf16:4}]});
    await push(group,45,'@Ai+mocks ทดสอบ');
    await push(group,48,'ฝากถาม @Ai+m',{mentions:[{label:'@Ai+m',memberRef:sender,startUtf16:7,endUtf16:12}]});
    await push(group,49,'https://example.invalid/inbox@Ai+m.example ทดสอบ');
    const rows = (await call('/events?'+new URLSearchParams({account,chat:group.chat}))).data.events;
    assert.equal(rows.find(row=>row.id===eventId(4)).type,'file');
    assert.equal((await read(group)).jobs.length,0);

    await push(group,42,'@Ai+m');
    assert.ok((await jobStatus(group,42,'draft')).answer);
    await push(group,50,'นับข้อความ @Ai+m');
    assert.deepEqual((await jobStatus(group,50,'draft')).tools,['room_message_count']);
    await push(group,51,'ช่วย @Ai+m ดูสถานะ');
    assert.ok((await jobStatus(group,51,'draft')).answer);

    const reportedName='@ชื่อที่ LINE แสดง';
    const request='นับข้อความ ';
    await push(direct,46,request+reportedName,{mentions:[{label:reportedName,memberRef:account,
      startUtf16:request.length,endUtf16:request.length+reportedName.length}]});
    assert.deepEqual((await jobStatus(direct,46,'draft')).tools,['room_message_count']);
    await configure(direct,{action:'policy',mode:'draft',provider:'demo',trigger:'command',callName:'ชื่อทดสอบ'});
    await push(direct,47,'@ชื่อทดสอบ: นับข้อความ');
    assert.deepEqual((await jobStatus(direct,47,'draft')).tools,['room_message_count']);
    assert.equal((await read(direct)).policy.callName,'ชื่อทดสอบ');
    await configure(direct,{action:'policy',mode:'draft',provider:'demo',trigger:'command',callName:'Ai+m'});

    assert.equal((await configure(group,{action:'add-document',title:'วันส่งมอบ',body:'ทีมส่งมอบวันพฤหัสบดี'})).status,201);
    await push(group,5,'@Ai+m จำว่า แผนมีรหัส 639');
    assert.equal((await push(group,5,'@Ai+m จำว่า แผนมีรหัส 639')).data.accepted,0);
    await push(group,6,'@Ai+m จำอะไร');
    assert.match((await jobStatus(group,6,'draft')).answer,/639/);
    await push(direct,7,'@Ai+m จำอะไร');
    assert.doesNotMatch((await jobStatus(direct,7,'draft')).answer,/639/);
    await push(group,8,'@Ai+m วันส่งมอบ');
    const rag = await jobStatus(group,8,'draft');
    assert.match(rag.answer,/พฤหัสบดี/);
    assert.deepEqual(rag.citations,['วันส่งมอบ']);
    await push(direct,9,'@Ai+m วันส่งมอบ');
    assert.deepEqual((await jobStatus(direct,9,'draft')).citations,[]);
    await push(group,10,'@Ai+m นับข้อความ');
    assert.deepEqual((await jobStatus(group,10,'draft')).tools,['room_message_count']);
    assert.equal((await configure(group,{action:'draft',eventId:eventId(1)})).status,202);
    await jobStatus(group,1,'draft');
    assert.equal((await signed('/api/agent/outbox',{action:'claim'})).data.job,null);
    assert.equal((await call('/api/agent/outbox',{action:'claim'})).status,401);

    const seqByProvider = { openbot:11,n8n:12,dify:13,openai:14,ollama:15 };
    for (const [provider,seq] of Object.entries(seqByProvider)) {
      assert.equal((await policy(group,'draft',provider)).status,200);
      await push(group,seq,'@Ai+m วันส่งมอบ');
      const job=await jobStatus(group,seq,'draft');
      assert.match(job.answer,/test answer/);
      if (['openai','ollama'].includes(provider)) assert.deepEqual(job.tools,['room_message_count']);
    }
    assert.equal(incoming.find(item=>item.path==='/openbot').auth,'Bearer fixture-token');
    const routed = incoming.find(item=>item.path==='/n8n').body;
    assert.equal(routed.documents[0].title,'วันส่งมอบ');
    assert.equal(typeof routed.permittedData.room_message_count,'number');
    assert.match(JSON.stringify(incoming.filter(item=>item.path==='/openai').at(-1).body.input),/function_call_output/);
    await close();
    await start(true);
    assert.equal((await read(group)).jobs.find(job=>job.eventId===eventId(15)).status,'draft');
    assert.equal((await read(group)).documents.length,1);
    assert.equal((await policy(group,'draft','dify')).status,200);
    await push(group,16,'@Ai+m ต่อจากเดิม');
    await jobStatus(group,16,'draft');
    assert.equal(incoming.filter(item=>item.path==='/dify').at(-1).body.conversation_id,'fixture-session');

    assert.equal((await policy(group,'auto','n8n')).status,200);
    assert.equal((await policy(direct,'auto','demo')).status,400);
    assert.equal((await policy(direct,'auto','n8n')).status,400);
    assert.equal((await read(direct)).allowSend,false);
    assert.equal((await policy(direct,'draft','n8n')).status,200);
    await push(direct,70,'@Ai+m ห้องอื่นต้องไม่มีสิทธิ์ส่ง');
    const otherDraft=await jobStatus(direct,70,'draft');
    assert.equal((await configure(direct,{action:'approve',id:otherDraft.id})).status,409);
    await push(group,17,'@Ai+m test output');
    await jobStatus(group,17,'reply_queued');
    await close();
    await start(true);
    assert.equal((await fetch(base+'/status')).status,200);
    assert.equal((await call('/api/status')).data.watch.verified,false);
    const deferred = (await signed('/api/agent/outbox',{action:'claim'})).data;
    assert.deepEqual(deferred,{job:null,waiting:'line-inventory'});
    await jobStatus(group,17,'reply_queued');
    assert.equal((await signed('/rooms/bridge',{type:'heartbeat'})).data.inventoryRequired,true);
    await register(group);
    assert.equal((await call('/api/status')).data.watch.verified,true);
    const outbound = (await signed('/api/agent/outbox',{action:'claim'})).data.job;
    assert.equal(outbound.chat,group.chat);
    assert.equal(outbound.account,account);
    assert.equal((await signed('/api/agent/outbox',{action:'claim'})).data.job,null);
    const blocked = await deliverAgentJob(outbound,async ()=>{
      throw Object.assign(new Error('Draft exists'),{code:'LINE_DRAFT_CONFLICT',sendStatus:'NOT_SENT'});
    });
    assert.equal(blocked,'waiting-draft');
    assert.equal((await signed('/api/agent/outbox',{action:'receipt',id:outbound.id,token:outbound.token,status:blocked})).status,200);
    const waiting = await jobStatus(group,17,'reply_queued');
    assert.equal(waiting.error,'waiting-draft');
    now+=29_999;
    assert.equal((await signed('/api/agent/outbox',{action:'claim'})).data.job,null);
    now+=1;
    const retried = (await signed('/api/agent/outbox',{action:'claim'})).data.job;
    assert.equal(retried.id,outbound.id);
    assert.notEqual(retried.token,outbound.token);
    const lineEvidence={};
    const waitingLine = await deliverAgentJob(retried,async()=>{
      throw Object.assign(new Error('Closed chat cannot be verified'),{code:'LINE_CHAT_UNVERIFIED',sendStatus:'NOT_SENT'});
    },'',lineEvidence);
    assert.equal(waitingLine,'waiting-line');
    assert.equal((await signed('/api/agent/outbox',{action:'receipt',id:retried.id,token:retried.token,status:waitingLine,...lineEvidence})).status,200);
    assert.equal((await jobStatus(group,17,'reply_queued')).sendCode,'LINE_CHAT_UNVERIFIED');
    now+=30_000;
    const reopened = (await signed('/api/agent/outbox',{action:'claim'})).data.job;
    assert.equal(reopened.id,outbound.id);
    const status = await deliverAgentJob(reopened,async (tool,args)=>{
      assert.equal(tool,'send_message_auto');
      assert.equal(args.expectedChatRef,group.chat);
      assert.equal(args.expectedOwnSenderRef,account);
      assert.equal(args.idempotencyKey,'agent-'+outbound.id);
      return {status:'RECORDED_LOCAL',localRecordVerified:true};
    });
    assert.equal(status,'recorded');
    assert.equal((await signed('/api/agent/outbox',{action:'receipt',id:outbound.id,token:'wrong',status})).status,409);
    assert.equal((await signed('/api/agent/outbox',{action:'receipt',id:outbound.id,token:outbound.token,status})).status,409);
    assert.equal((await signed('/api/agent/outbox',{action:'receipt',id:reopened.id,token:reopened.token,status})).status,200);
    await jobStatus(group,17,'sent');

    await push(group,18,'@Ai+m send unknown');
    await jobStatus(group,18,'reply_queued');
    const uncertain = (await signed('/api/agent/outbox',{action:'claim'})).data.job;
    now+=361_000;
    assert.equal((await signed('/api/agent/outbox',{action:'claim'})).data.job,null);
    await jobStatus(group,18,'send_unknown');
    await push(group,19,'@Ai+m later reply');
    await jobStatus(group,19,'reply_queued');
    assert.equal((await signed('/api/agent/outbox',{action:'claim'})).data.job,null);
    assert.equal((await configure(group,{action:'resolve-send',id:uncertain.id,recorded:false})).status,200);
    const after = (await signed('/api/agent/outbox',{action:'claim'})).data.job;
    assert.notEqual(after.id,uncertain.id);
    const evidence={};
    const refused=await deliverAgentJob(after,async()=>{
      throw Object.assign(new Error('fixture refusal'),{code:'LINE_DRAFT_UNREADABLE',sendStatus:'NOT_SENT'});
    },'',evidence);
    assert.deepEqual(evidence,{code:'LINE_DRAFT_UNREADABLE',provenUnsent:true});
    assert.equal((await signed('/api/agent/outbox',{action:'receipt',id:after.id,token:after.token,status:refused,...evidence})).status,200);
    assert.equal((await jobStatus(group,19,'send_failed')).canRetry,true);
    assert.equal((await configure(group,{action:'retry-send',id:uncertain.id})).status,409);
    assert.equal((await configure(direct,{action:'retry-send',id:after.id})).status,409);
    assert.equal((await configure(group,{action:'retry-send',id:after.id})).status,202);
    assert.equal((await configure(group,{action:'retry-send',id:after.id})).status,409);
    const same = (await signed('/api/agent/outbox',{action:'claim'})).data.job;
    assert.equal(same.id,after.id);
    assert.equal((await signed('/api/agent/outbox',{action:'receipt',id:same.id,token:same.token,status:'recorded'})).status,200);
    await jobStatus(group,19,'sent');
    await push(group,71,'@Ai+m fixture retry AI');
    const aiFailed = await jobStatus(group,71,'failed');
    assert.equal(aiFailed.aiDetails.requestBytes,32000);
    assert.equal(aiFailed.canRetry,true);
    assert.equal((await configure(group,{action:'retry-ai',id:aiFailed.id})).status,202);
    const aiRecovered = await jobStatus(group,71,'reply_queued');
    assert.equal(aiRecovered.id,aiFailed.id);
  } finally {
    await close();
    await new Promise(resolve=>vendor.close(resolve));
    await rm(work,{recursive:true,force:true});
  }
});

test('deliverAgentJob sends only attachments inside the configured directory', async t => {
  const parsed = parseAgentDelivery('สรุปให้แล้วครับ\n[LINE_FILE] C:\\temp\\slides.pdf\n[LINE_FILE] "C:\\temp\\img 1.png"');
  assert.equal(parsed.text, 'สรุปให้แล้วครับ');
  assert.deepEqual(parsed.files, ['C:\\temp\\slides.pdf', 'C:\\temp\\img 1.png']);
  const work = await mkdtemp(join(tmpdir(),'line-agent-files-'));
  t.after(() => rm(work,{recursive:true,force:true}));
  const folder = join(await realpath(work),'outgoing');
  await mkdir(folder);
  const filePath = join(folder,'slides.pdf');
  const outside = join(work,'private.pdf');
  await writeFile(filePath,'generated test file');
  await writeFile(outside,'outside the delivery folder');

  const calls = [];
  const call = async (name, args) => {
    calls.push({ name, args });
    return { status: 'RECORDED_LOCAL', localRecordVerified: true };
  };
  const job = {
    id: '11111111-2222-3333-4444-555555555555',
    account: group.account,
    chat: group.chat,
    kind: 'group',
    roomName: group.name,
    answer: 'พร้อมส่งครับ\n[LINE_FILE] '+filePath,
  };
  assert.equal(await deliverAgentJob(job,call,''),'refused');
  assert.equal(await deliverAgentJob({...job,answer:'[LINE_FILE] '+outside},call,folder),'refused');
  assert.equal(calls.length,0);
  const status = await deliverAgentJob(job, call, folder);
  assert.equal(status, 'recorded');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, 'send_message_auto');
  assert.equal(calls[0].args.message, 'พร้อมส่งครับ');
  assert.equal(calls[1].name, 'send_file_auto');
  assert.equal(calls[1].args.filePath, filePath);
  assert.equal(calls[1].args.idempotencyKey, 'agent-11111111-2222-3333-4444-555555555555-file-0');
});
