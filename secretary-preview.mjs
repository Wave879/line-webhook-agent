import { createHmac,randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createWebhookServer } from './server.mjs';
import { createProviders } from './agent-providers.mjs';

export async function startSecretaryPreview(port=0,{providers=createProviders({}),provider='demo'}={}) {
  const secret=randomBytes(32).toString('hex');
  const account='sender:'+'a'.repeat(24);
  const sender='sender:'+'b'.repeat(24);
  const rooms=[
    {account,chat:'chat:'+'c'.repeat(24),name:'โครงการตัวอย่าง',kind:'group'},
    {account,chat:'chat:'+'d'.repeat(24),name:'แชตส่วนตัวตัวอย่าง',kind:'direct'},
  ];
  const server=createWebhookServer({desktopSecret:secret,agentProviders:providers,secretaryOptions:{env:{}}});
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
      await post('/api/agent',{...room,action:'policy',mode:'draft',provider,trigger:'command'});
      await post('/api/secretary',{...room,action:'set-policy',role:'draft',connectorRead:false,connectorWrite:false,media:false});
      await post('/webhook',{ownSenderRef:account,chatRef:room.chat,chatName:room.name,chatIdentity:{kind:room.kind},messages:[
        {sourceRef:'message:'+(index+1).toString(16).padStart(24,'0'),sourceTimestamp:Date.now(),
          senderRef:sender,sender:'ผู้ส่งตัวอย่าง',text:index?'ขอนัดคุยพรุ่งนี้ได้ไหม?':'ด่วน ช่วยทำรายงานทดสอบ',contentType:0},
      ]},true);
      await post('/api/agent',{...room,action:'add-document',title:'คู่มือทดสอบ '+room.name,
        body:index?'แชตส่วนตัวใช้รหัส DM-02':'รายงานโครงการใช้รหัส ABC-01'});
    }
    return {server,base,rooms};
  }catch(error){server.close();throw error;}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {base}=await startSecretaryPreview(Number(process.env.SECRETARY_PREVIEW_PORT ?? 3036));
  console.log('เลขา LINE · ข้อมูลจำลองในหน่วยความจำ · '+base+'/secretary');
}
