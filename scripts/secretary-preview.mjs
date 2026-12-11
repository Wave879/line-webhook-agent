import { createHmac,randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createWebhookServer } from '../src/server.mjs';
import { createProviders } from '../src/agent/agent-providers.mjs';

const simulatedDrive={
  env:{GOOGLE_DRIVE_CLIENT_ID:'preview',GOOGLE_DRIVE_CLIENT_SECRET:'preview',GOOGLE_DRIVE_REFRESH_TOKEN:'preview'},
  async request(input) {
    const url=new URL(input);
    if (url.host==='oauth2.googleapis.com') return Response.json({access_token:'preview'});
    if (url.pathname.endsWith('/about')) return Response.json({});
    if (!url.pathname.includes('/files/drive_example_01')) return new Response(null,{status:404});
    if (url.pathname.endsWith('/export')) return new Response('ขั้นตอนอนุมัติรายงานใช้รหัส DRIVE-01');
    return Response.json({name:'คู่มือ Drive ตัวอย่าง',mimeType:'application/vnd.google-apps.document'});
  },
};

export async function startSecretaryPreview(port=0,{providers=createProviders({}),provider='demo',simulateIntegrations=false,publicPort}={}) {
  const secret=randomBytes(32).toString('hex');
  const account='sender:'+'a'.repeat(24);
  const sender='sender:'+'b'.repeat(24);
  const rooms=[
    {account,chat:'chat:'+'c'.repeat(24),name:'โครงการตัวอย่าง',kind:'group'},
    {account,chat:'chat:'+'d'.repeat(24),name:'แชตส่วนตัวตัวอย่าง',kind:'direct'},
  ];
  const server=createWebhookServer({desktopSecret:secret,agentProviders:providers,preview:true,
    driveOptions:simulateIntegrations?simulatedDrive:{env:{}},secretaryOptions:simulateIntegrations?{
      env:{SECRETARY_TOOLS_URL:'http://preview.invalid'},
      async request(_url,options) {
        const payload=JSON.parse(options.body);
        return payload.action==='calendar.availability'?Response.json({free:true,summary:'ปฏิทินจำลองว่าง'}):new Response(null,{status:400});
      },
    }:{env:{}}});
  server.listen(port,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  async function post(path,data,signed=false){
    const body=JSON.stringify(data);
    const response=await fetch(base+path,{method:'POST',body,headers:{'content-type':'application/json',
      ...(signed?{'x-desktop-signature':createHmac('sha256',secret).update(body).digest('base64')}:{})}});
    if (!response.ok) throw Error(path+' returned '+response.status);
    return response.json();
  }
  try{
    await post('/rooms/bridge',{type:'inventory',account,chats:rooms.map(room=>({
      chatName:room.name,chatType:room.kind,chatRef:room.chat,
    }))},true);
    for(const [index,room] of rooms.entries()){
      await post('/rooms',{action:'watch',id:account+'/'+room.chat,enabled:true});
      await post('/api/agent',{...room,action:'policy',mode:'draft',provider:index?'demo':provider,trigger:'command'});
      await post('/api/secretary',{...room,action:'set-policy',role:'draft',connectorRead:false,connectorWrite:false,media:false});
      await post('/webhook',{ownSenderRef:account,chatRef:room.chat,chatName:room.name,chatIdentity:{kind:room.kind},messages:[
        {sourceRef:'message:'+(index+1).toString(16).padStart(24,'0'),sourceTimestamp:Date.now(),
          senderRef:sender,sender:'ผู้ส่งตัวอย่าง',text:index?'ขอนัดคุยพรุ่งนี้ได้ไหม?':'ด่วน ช่วยทำรายงานทดสอบ',contentType:0},
      ]},true);
      await post('/api/agent',{...room,action:'add-document',title:'คู่มือทดสอบ '+room.name,
        body:index?'แชตส่วนตัวใช้รหัส DM-02':'รายงานโครงการใช้รหัส ABC-01'});
    }
    if(simulateIntegrations) {
      const [group,direct]=rooms;
      const hour=3_600_000;
      const now=Date.now();
      await post('/api/agent/settings',{...group,action:'set-public-board',title:'โครงการตัวอย่าง',enabled:true});
      const sample=[['สรุปความคืบหน้าโครงการ','ทีมโครงการ',hour],['ตรวจรายการเอกสารก่อนส่ง','ปริม',-hour],
        ['เตรียมวาระสำหรับประชุมทีม','นที',26*hour],['รวบรวมข้อมูลรอบแรก','ปริม',-hour,'done']];
      for(const [title,owner,offset,status] of sample) {
        const task=await post('/api/secretary',{...group,action:'task',title,owner,dueAt:now+offset});
        if(status) await post('/api/secretary',{...group,action:'update-task',id:task.id,status});
        await post('/api/secretary',{...group,action:'publish-task',id:task.id,title,assigner:'ทีมประสานงาน',assignee:owner});
      }
      const meeting=await post('/api/secretary',{...group,action:'meeting',title:'คุยความคืบหน้ากับทีม',start:now+2*hour,end:now+3*hour});
      await post('/api/secretary',{...group,action:'publish-meeting',id:meeting.id,title:'นัดอัปเดตความคืบหน้า'});
      await post('/api/secretary',{...direct,action:'task',title:'เตรียมหัวข้อคุยครั้งถัดไป',owner:'บัญชีตัวอย่าง',dueAt:now+24*hour});
      if(provider==='openbot') {
        const requests=[['f','รหัสรายงานโครงการตัวอย่างคืออะไร '],['e','']];
        await post('/webhook',{ownSenderRef:account,chatRef:group.chat,chatName:group.name,chatIdentity:{kind:group.kind},delivery:'live',
          messages:requests.map(([ref,question])=>({sourceRef:'message:'+ref.repeat(24),sourceTimestamp:Date.now(),senderRef:sender,
            sender:'ผู้ส่งตัวอย่าง',text:question+'@Ai+m',contentType:0,
            mentions:[{memberRef:account,label:'@Ai+m',startUtf16:question.length,endUtf16:question.length+5}],
          }))},true);
      } else {
        await post('/api/secretary',{...group,action:'agent-draft',eventId:'message:'+('1'.padStart(24,'0')),tone:'internal'});
      }
    }
    let publicBase;
    if(publicPort!==undefined) {
      server.publicWorkspace.listen(publicPort,'127.0.0.1');
      await once(server.publicWorkspace,'listening');
      publicBase='http://127.0.0.1:'+server.publicWorkspace.address().port;
    }
    return {server,base,rooms,publicBase};
  }catch(error){server.close();throw error;}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const useOpenBot=process.env.SECRETARY_PREVIEW_OPENBOT==='1';
  const {base,publicBase}=await startSecretaryPreview(Number(process.env.SECRETARY_PREVIEW_PORT ?? 3036),{
    simulateIntegrations:true,publicPort:Number(process.env.SECRETARY_PUBLIC_PREVIEW_PORT ?? 3037),
    ...(useOpenBot?{provider:'openbot',providers:createProviders({...process.env,OPENBOT_AGENT_URL:''})}:{}),
  });
  console.log('Webhook Log · '+base+' · CEO FLOW · '+publicBase+' · ข้อมูลจำลอง');
}
