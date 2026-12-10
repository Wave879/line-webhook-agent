const api = 'https://www.googleapis.com/drive/v3/';
const textTypes = new Set(['text/plain','text/markdown','text/csv','application/json']);
const idPattern = /^[A-Za-z0-9_-]{10,160}$/;

export class DriveError extends Error {
  constructor(status,message) {
    super(message);
    this.status=status;
  }
}

function fileId(input) {
  if (typeof input!=='string'||input.length>1000) throw new DriveError(400,'ระบุลิงก์หรือ ID ของไฟล์ Google Drive');
  const value=input.trim();
  if (idPattern.test(value)) return value;
  let url;
  try { url=new URL(value); } catch { throw new DriveError(400,'ลิงก์ไฟล์ Google Drive ไม่ถูกต้อง'); }
  const id=/\/d\/([\w-]+)(?:\/|$)/.exec(url.pathname)?.[1] ?? url.searchParams.get('id');
  if (url.protocol!=='https:'||!['drive.google.com','docs.google.com'].includes(url.host)||!idPattern.test(id??'')) {
    throw new DriveError(400,'ลิงก์ไฟล์ Google Drive ไม่ถูกต้อง');
  }
  return id;
}

export function createGoogleDrive({env=process.env,request=fetch}={}) {
  const {GOOGLE_DRIVE_CLIENT_ID,GOOGLE_DRIVE_CLIENT_SECRET,GOOGLE_DRIVE_REFRESH_TOKEN}=env;
  const configured=!!(GOOGLE_DRIVE_CLIENT_ID&&GOOGLE_DRIVE_CLIENT_SECRET&&GOOGLE_DRIVE_REFRESH_TOKEN);

  async function fetchGoogle(url,options) {
    let response;
    try { response=await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(12_000)}); }
    catch { throw new DriveError(502,'ติดต่อ Google Drive ไม่ได้'); }
    if (!response.ok) {
      await response.body?.cancel().catch(()=>{});
      if (response.status===403||response.status===404) throw new DriveError(422,'บัญชีที่เชื่อมยังไม่มีสิทธิ์อ่านไฟล์หรือเปิดใช้ Drive API');
      throw new DriveError(502,'Google ปฏิเสธคำขอ ตรวจการอนุญาตและการตั้งค่า OAuth');
    }
    return response;
  }

  async function readJson(response) {
    try {
      const data=await response.json();
      if (!data||typeof data!=='object'||Array.isArray(data)) throw Error('invalid response');
      return data;
    }
    catch { throw new DriveError(502,'อ่านผลจาก Google Drive ไม่ได้'); }
  }

  async function credentials() {
    if (!configured) throw new DriveError(503,'ยังไม่ได้ตั้งค่า Google Drive OAuth บนเซิร์ฟเวอร์');
    const response=await fetchGoogle('https://oauth2.googleapis.com/token',{
      method:'POST',body:new URLSearchParams({client_id:GOOGLE_DRIVE_CLIENT_ID,client_secret:GOOGLE_DRIVE_CLIENT_SECRET,
        refresh_token:GOOGLE_DRIVE_REFRESH_TOKEN,grant_type:'refresh_token'}),
    });
    const {access_token:token}=await readJson(response);
    if (typeof token!=='string'||!token) throw new DriveError(502,'Google ไม่ได้ส่งสิทธิ์เข้าถึงไฟล์');
    return {headers:{authorization:'Bearer '+token}};
  }

  async function check() {
    const response=await fetchGoogle(api+'about?fields=storageQuota(limit)',await credentials());
    await response.body?.cancel().catch(()=>{});
    return {ok:true};
  }

  async function read(input) {
    const id=fileId(input);
    const options=await credentials();
    const url=api+'files/'+id;
    const meta=await readJson(await fetchGoogle(url+'?fields=name,mimeType,trashed&supportsAllDrives=true',options));
    if (meta.trashed||typeof meta.name!=='string'||!meta.name.trim()) throw new DriveError(422,'ไฟล์นี้นำเข้าไม่ได้');
    const docs=meta.mimeType==='application/vnd.google-apps.document';
    if (!docs&&!textTypes.has(meta.mimeType)) throw new DriveError(422,'รองรับ Google Docs และไฟล์ข้อความ TXT, MD, CSV, JSON');
    const response=await fetchGoogle(url+(docs?'/export?mimeType=text%2Fplain':'?alt=media&supportsAllDrives=true'),options);
    const decoder=new TextDecoder('utf-8',{fatal:true});
    let body='';
    try {
      for await (const chunk of response.body) {
        body+=decoder.decode(chunk,{stream:true});
        if (body.length>60_000) throw new DriveError(422,'เอกสารต้องมีไม่เกิน 60,000 ตัวอักษร');
      }
      body+=decoder.decode();
    } catch (error) {
      if (error instanceof DriveError) throw error;
      throw new DriveError(422,'อ่านไฟล์เป็นข้อความ UTF-8 ไม่ได้');
    }
    if (!body.trim()) throw new DriveError(422,'เอกสารว่าง');
    return {id,title:meta.name.trim().slice(0,140),body};
  }

  return { configured,check,read };
}
