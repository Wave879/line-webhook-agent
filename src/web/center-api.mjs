export function createCenterApi({inbox,rooms,names,loadImage,status,readJson,json}) {
  let running=null;
  let stopped=false;
  async function archive(event) {
    const saved=inbox.center.file(event.accountId,event.chat.id,event.id);
    if(saved?.state==='saved') return {state:'saved'};
    if(event.type!=='image') {
      inbox.center.missingFile(event,'unsupported');
      return {state:'unsupported'};
    }
    try {
      const image=await loadImage(event);
      if(!image?.bytes?.length || image.bytes.length>12*1024*1024 ||
          !['image/png','image/jpeg'].includes(image.mimeType)) {
        inbox.center.missingFile(event,'unavailable');
        return {state:'unavailable'};
      }
      inbox.center.saveFile(event,image.bytes,image.mimeType);
      return {state:'saved'};
    } catch {
      inbox.center.missingFile(event,'unavailable');
      return {state:'unavailable'};
    }
  }
  const timer=setInterval(()=>{
    if(stopped||running) return;
    const snapshot=rooms.snapshot();
    if(!snapshot.inventory?.account||snapshot.inventory.error) return;
    const event=inbox.center.pendingImages()[0];
    if(!event||!snapshot.rooms.some(room=>room.enabled&&room.account===event.accountId&&room.chatRef===event.chat.id))return;
    running=archive(event).catch(()=>{}).finally(()=>{running=null;});
  },15_000);
  timer.unref();
  return {
    async stop(){stopped=true;clearInterval(timer);await running;},
    async handle(request,response,path,query) {
      if(!path.startsWith('/api/center/'))return false;
      const fail=(code,message)=>{throw Object.assign(new Error(message),{status:code});};
      const origin=request.headers.origin;
      if(request.headers['sec-fetch-site']==='cross-site'||(origin&&origin!=='http://'+request.headers.host))
        fail(403,'เปิดจาก LINE CENTER บนเครื่องนี้');
      if(!['GET','POST'].includes(request.method))fail(405,'ไม่รองรับคำขอนี้');
      const action=path.slice('/api/center/'.length);
      if(request.method==='GET'&&action==='overview') {
        json(response,200,{...inbox.center.totals(),...await status()});
        return true;
      }
      if(request.method==='POST'&&(origin!=='http://'+request.headers.host||
          request.headers['content-type']?.split(';')[0]!=='application/json'))fail(403,'บันทึกจากหน้า LINE CENTER');
      const data=request.method==='POST'?await readJson(request,undefined,undefined,12*1024*1024):Object.fromEntries(query);
      if(!data||typeof data!=='object'||Array.isArray(data))fail(400,'ข้อมูลคำขอไม่ถูกต้อง');
      const room=rooms.snapshot().rooms.find(room=>room.account===data.account&&room.chatRef===data.chat);
      if(!room)fail(404,'ไม่พบห้องในทะเบียน');
      const scope={account:room.account,chat:room.chatRef};
      if(request.method==='GET'&&action==='trace') {
        const event=inbox.event(scope.account,scope.chat,data.id);
        if(!event)fail(404,'ไม่พบข้อความในห้องนี้');
        json(response,200,{event:names.display(event),job:inbox.agent.event(scope.account,scope.chat,data.id)??null,
          steps:inbox.center.timeline(scope.account,scope.chat,data.id)});
      } else if(request.method==='GET'&&['search','files'].includes(action)) {
        const from=data.from?Number(data.from):0,to=data.to?Number(data.to):Number.MAX_SAFE_INTEGER;
        if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from)fail(400,'ช่วงเวลาไม่ถูกต้อง');
        if((data.q??'').length>1000)fail(400,'คำค้นยาวเกินไป');
        const filters={...scope,q:data.q??'',from,to};
        const rows=action==='files'?inbox.center.files(filters):inbox.center.search(filters);
        json(response,200,{rows:rows.map(row=>names.display(row)),limit:100});
      } else if(request.method==='GET'&&action==='members') {
        const rows=inbox.center.members(scope.account,scope.chat).map(row=>{
          const event=names.display(row.event);
          return {id:row.sender,name:event.sender.name??null,nameSource:event.sender.nameSource??null,
            own:event.sender.own,messages:row.messages,lastSeen:row.lastSeen};
        });
        json(response,200,{rows,scope:'observed-senders',limit:1000});
      } else if(request.method==='GET'&&action==='file') {
        const event=inbox.event(scope.account,scope.chat,data.id);
        const file=event&&inbox.center.file(scope.account,scope.chat,data.id);
        if(!file?.bytes)fail(404,'ยังไม่มีสำเนาไฟล์นี้');
        response.writeHead(200,{'content-type':file.mime,'cache-control':'no-store',
          'content-disposition':data.download==='1'?'attachment':'inline','x-content-type-options':'nosniff',
          'content-security-policy':"default-src 'none'; sandbox"});
        response.end(Buffer.from(file.bytes));
      } else if(request.method==='POST'&&action==='archive') {
        const event=inbox.event(scope.account,scope.chat,data.id);
        if(!event)fail(404,'ไม่พบข้อความต้นทาง');
        if(running)fail(409,'กำลังสำรองรูปอื่นอยู่');
        running=archive(event);
        try {json(response,200,await running);} finally {running=null;}
      } else if(request.method==='POST'&&action==='upload') {
        const event=inbox.event(scope.account,scope.chat,data.id);
        if(!event||!['image','file','video','audio'].includes(event.type))fail(404,'ไม่พบเหตุการณ์ไฟล์');
        if(typeof data.base64!=='string'||data.base64.length>11*1024*1024||
            data.base64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(data.base64))fail(400,'ไฟล์ไม่ถูกต้อง');
        const bytes=Buffer.from(data.base64,'base64');
        if(!bytes.length||bytes.length>8*1024*1024)fail(400,'ขนาดไฟล์ต้องอยู่ระหว่าง 1 ไบต์ถึง 8 MiB');
        const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
        const jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
        const pdf=bytes.subarray(0,5).toString()==='%PDF-';
        const mime=png?'image/png':jpeg?'image/jpeg':pdf?'application/pdf':'application/octet-stream';
        if(event.type==='image'&&!png&&!jpeg)fail(400,'เหตุการณ์รูปภาพต้องใช้ PNG หรือ JPEG');
        json(response,201,{state:'saved',...inbox.center.saveFile(event,bytes,mime)});
      } else fail(404,'ไม่พบคำขอ');
      return true;
    },
  };
}
