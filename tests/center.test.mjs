import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createWebhookServer } from '../server.mjs';
import { createInbox } from '../src/storage/inbox.mjs';
import { backupData, restoreData } from '../src/storage/backup.mjs';
import { commandDate } from '../src/agent/secretary.mjs';

test('Thai command dates anchor to the source message in Bangkok and require an explicit time',()=>{
  const reference=Date.parse('2026-12-31T23:50:00+07:00');
  assert.equal(commandDate('พรุ่งนี้ 15:00',reference),Date.parse('2027-01-01T15:00:00+07:00'));
  assert.equal(commandDate('ศุกร์นี้ 09:30',reference),Date.parse('2027-01-01T09:30:00+07:00'));
  assert.throws(()=>commandDate('พรุ่งนี้',reference),/ระบุวันและเวลา/);
  assert.throws(()=>commandDate('พรุ่งนี้ 25:00',reference),/เวลาไม่ถูกต้อง/);
  assert.throws(()=>commandDate('2027-02-30 12:00',reference),/ไม่ถูกต้อง/);
});

test('LINE CENTER scopes search, files, members and durable processing trace; restored backups preserve bytes', async t=>{
  const directory=await mkdtemp(join(tmpdir(),'line-center-'));
  const secret='center-test-only';
  const account='sender:'+'a'.repeat(24), sender='sender:'+'b'.repeat(24);
  const group={account,chat:'chat:'+'c'.repeat(24),name:'กลุ่มทดสอบ',kind:'group'};
  const direct={account,chat:'chat:'+'d'.repeat(24),name:'ส่วนตัวทดสอบ',kind:'direct'};
  const id=i=>'message:'+i.toString(16).padStart(24,'0');
  const now=Date.now();
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1cAAAAASUVORK5CYII=','base64');
  const calls=[];
  let app,base;
  try{
    app=createWebhookServer({desktopSecret:secret,inboxFile:join(directory,'line-log.sqlite'),
      roomsFile:join(directory,'line-desktop-rooms.json'),
      agentProviders:{available:{demo:true},async run(job,context){
        calls.push({job,context});
        return {answer:'ผลทดสอบ',citations:[],tools:[]};
      }},loadImage:async()=>({bytes:png,mimeType:'image/png'})});
    app.listen(0,'127.0.0.1');await once(app,'listening');
    base='http://127.0.0.1:'+app.address().port;
    const request=async(path,data,{signed=false,origin=base}={})=>{
      const body=data===undefined?undefined:JSON.stringify(data);
      const response=await fetch(base+path,{method:body?'POST':'GET',headers:body?{
        'content-type':'application/json',origin,
        ...(signed?{'x-desktop-signature':createHmac('sha256',secret).update(body).digest('base64')}:{})}:{},body});
      return {status:response.status,data:await response.json()};
    };
    const q=room=>new URLSearchParams({account:room.account,chat:room.chat});
    const incoming=(room,i,text,contentType=0,media)=>request('/webhook',{
      ownSenderRef:account,chatRef:room.chat,chatName:room.name,chatIdentity:{kind:room.kind},delivery:'live',
      messages:[{sourceRef:id(i),sourceTimestamp:Math.max(now,Date.now()),senderRef:sender,sender:'สมาชิกทดสอบ',text,contentType,media}],
    },{signed:true});
    await request('/rooms/bridge',{type:'inventory',account,chats:[group,direct].map(row=>({chatName:row.name,chatRef:row.chat,chatType:row.kind}))},{signed:true});
    for(const room of [group,direct]){
      await request('/rooms',{action:'watch',id:room.account+'/'+room.chat,enabled:true});
      await request('/api/agent',{...room,action:'policy',mode:'draft',provider:'demo',trigger:'command'});
    }
    await incoming(group,1,'เอกสารข้อมูลโครงการ ABC');
    await incoming(direct,2,'PRIVATE-DM-ONLY');
    await incoming(group,3,null,1,{mediaType:'image'});
    await incoming(group,4,null,99,{mediaType:'file',fileName:'sample.pdf'});
    await t.test('duplicate webhook creates one event and one received step',async()=>{
      assert.equal((await incoming(group,1,'เอกสารข้อมูลโครงการ ABC')).data.accepted,0);
      const trace=(await request('/api/center/trace?'+q(group)+'&id='+id(1))).data;
      assert.deepEqual(trace.steps.map(row=>row.stage),['received','stored']);
      assert.equal(trace.job,null);
    });
    await t.test('search and members remain room scoped',async()=>{
      const query='/api/center/search?'+q(group);
      assert.equal((await request(query+'&q=PRIVATE-DM-ONLY')).data.rows.length,0);
      assert.equal((await request(query+'&q=ABC')).data.rows.length,1);
      assert.equal((await request(query+'&from=bad')).status,400);
      const rows=(await request('/api/center/members?'+q(group))).data.rows;
      assert.equal(rows[0].messages,3);
      assert.equal(rows[0].name,'สมาชิกทดสอบ');
      assert.equal((await request('/api/center/trace?'+q(direct)+'&id='+id(1))).status,404);
    });
    await t.test('archives image bytes, rejects cross-origin and marks unavailable formats explicitly',async()=>{
      const action={...group,id:id(3)};
      assert.equal((await request('/api/center/archive',action,{origin:'https://untrusted.invalid'})).status,403);
      assert.equal((await request('/api/center/archive',action)).data.state,'saved');
      assert.equal((await request('/api/center/archive',{...group,id:id(4)})).data.state,'unsupported');
      const image=await fetch(base+'/api/center/file?'+q(group)+'&id='+id(3));
      assert.equal(image.headers.get('content-type'),'image/png');
      assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
      assert.equal((await fetch(base+'/api/center/file?'+q(direct)+'&id='+id(3))).status,404);
      const upload=await request('/api/center/upload',{...group,id:id(4),base64:Buffer.from('%PDF-1.7\nfixture').toString('base64')});
      assert.equal(upload.status,201);
      assert.equal((await request('/api/center/files?'+q(group))).data.rows.filter(row=>row.backup.state==='saved').length,2);
    });
    await t.test('knowledge step supplies scoped evidence and completes before the draft',async()=>{
      await incoming(group,5,'@Ai+m ค้นเอกสารข้อมูลโครงการ ABC');
      let result;
      for(let attempt=0;attempt<60;attempt++){
        result=await request('/api/center/trace?'+q(group)+'&id='+id(5));
        if(result.data.job?.status==='draft')break;
        await delay(50);
      }
      assert.equal(result.data.job.status,'draft');
      assert.deepEqual(result.data.steps.map(step=>step.stage),['received','stored','group-assistant','knowledge-agent','answer','delivery']);
      assert.ok(calls[0].context.messageReferences.some(ref=>ref.eventId===id(1)));
      assert.ok(!JSON.stringify(calls[0].context).includes('PRIVATE-DM-ONLY'));
      await incoming(group,5,'@Ai+m ค้นเอกสารข้อมูลโครงการ ABC');
      await delay(80);
      assert.equal(calls.length,1);
    });
    await t.test('public listener denies new admin pages and APIs',async()=>{
      app.publicWorkspace.listen(0,'127.0.0.1');await once(app.publicWorkspace,'listening');
      const publicBase='http://127.0.0.1:'+app.publicWorkspace.address().port;
      for(const path of ['/overview','/library','/members','/trace','/settings','/center.js','/api/center/overview','/api/center/file']){
        assert.equal((await fetch(publicBase+path)).status,404,path);
      }
    });
    await t.test('online backup restores events, trace and files with checksums',async()=>{
      const folder=join(directory,'backup');
      await backupData(directory,folder);
      await assert.rejects(backupData(directory,folder),/empty/);
      const restored=join(directory,'restored');
      await restoreData(folder,restored);
      const recovered=createInbox(join(restored,'line-log.sqlite'));
      try{
        assert.deepEqual(Buffer.from(recovered.center.file(group.account,group.chat,id(3)).bytes),png);
        assert.equal(recovered.center.timeline(group.account,group.chat,id(5)).at(-1).state,'draft');
        assert.equal(recovered.count(group.account,group.chat),4);
      }finally{recovered.close();}
      const manifest=JSON.parse(await readFile(join(folder,'manifest.json'),'utf8'));
      manifest.files[0].sha256='tampered';
      await writeFile(join(folder,'manifest.json'),JSON.stringify(manifest));
      await assert.rejects(restoreData(folder,join(directory,'tampered')),/checksum/);
    });
  }finally{
    if(app?.listening)await new Promise(resolve=>app.close(resolve));
    await delay(80);
    await rm(directory,{recursive:true,force:true});
  }
});
