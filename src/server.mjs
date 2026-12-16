import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { desktopEvents, lineEvent, linkedNames } from './line/events.mjs';
import { createRoomRegistry } from './line/rooms.mjs';
import { readDesktopImage } from './line/desktop-bridge.mjs';
import { verifySticker } from './line/stickers.mjs';
import { createSenderNames } from './line/senders.mjs';
import { matchHistoryNames, parseExportedHistory } from './line/history-names.mjs';
import { createMcpConfig, McpConfigError } from './line/mcp-config.mjs';
import { createInbox } from './storage/inbox.mjs';
import { validRoom } from './agent/agent-store.mjs';
import { SecretaryError } from './agent/secretary.mjs';
import { createProviders, startAgentWorker } from './agent/agent-providers.mjs';
import { createGoogleDrive, DriveError } from './integrations/google-drive.mjs';
import { createWorkspaceServer, workspaceAssets } from './web/workspace-server.mjs';
import { readRuntimeEnv } from './runtime-env.mjs';
import { createCenterApi } from './web/center-api.mjs';

const webDirectory = new URL('../web/', import.meta.url);
const readWebFile = file => readFileSync(new URL(file, webDirectory), 'utf8');

const maxBodyBytes = 256 * 1024;
const replyUrl = 'https://api.line.me/v2/bot/message/reply';
const mockSecret = 'local-demo-only';
const eventLifetime = 24 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function signature(body, secret) {
  return createHmac('sha256', secret).update(body).digest('base64');
}

async function readJson(request, secret, signatureHeader = 'x-line-signature', limit = maxBodyBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new HttpError(413, 'Request body too large');
  const body = Buffer.concat(chunks);

  if (secret) {
    const header = request.headers[signatureHeader];
    const expected = Buffer.from(signature(body, secret));
    const received = Buffer.from(typeof header === 'string' ? header : '');
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new HttpError(401, 'Invalid LINE signature');
    }
  }

  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

function json(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

function replyFor(event) {
  if (event.source?.type !== 'user' || event.mode === 'standby' ||
      typeof event.replyToken !== 'string' || !event.replyToken) return null;
  if (event.type === 'follow') return 'สวัสดีครับ ขอบคุณที่เพิ่มเพื่อน!';
  if (event.type !== 'message' || event.message?.type !== 'text') return null;
  return 'ได้รับข้อความแล้ว: ' + event.message.text.slice(0, 4900).replace(/[\uD800-\uDBFF]$/u, '');
}

function mockPayload(sample) {
  const { scenario, text, chat = 'direct', messageType = 'text' } = sample ?? {};
  const scenarios = ['message', 'follow', 'verify', 'invalid-signature'];
  if (!scenarios.includes(scenario)) throw new HttpError(400, 'Unknown scenario');
  if (!['direct', 'group', 'room'].includes(chat)) throw new HttpError(400, 'Unknown chat type');
  const payload = { destination: 'U' + '0'.repeat(32), events: [] };
  if (scenario === 'verify') return payload;
  const event = {
    type: scenario === 'follow' ? 'follow' : 'message',
    webhookEventId: randomUUID(),
    deliveryContext: { isRedelivery: false },
    timestamp: Date.now(),
    mode: 'active',
    source: { type: 'user', userId: 'U' + '1'.repeat(32) },
    replyToken: randomUUID().replaceAll('-', ''),
  };
  if (event.type === 'message') {
    if (chat === 'group') Object.assign(event.source, { type: 'group', groupId: 'C' + '2'.repeat(32) });
    if (chat === 'room') Object.assign(event.source, { type: 'room', roomId: 'R' + '3'.repeat(32) });
    const mediaExamples = {
      image: { contentProvider: { type: 'line' } },
      file: { fileName: 'ใบเสนอราคา.pdf', fileSize: 245760 },
      sticker: { packageId: '446', stickerId: '1988' },
      audio: { duration: 3500, contentProvider: { type: 'line' } },
      video: { duration: 12000, contentProvider: { type: 'line' } },
      location: { latitude: 13.7563, longitude: 100.5018, address: 'กรุงเทพมหานคร' },
    };
    if (messageType !== 'text' && !Object.hasOwn(mediaExamples, messageType)) {
      throw new HttpError(400, 'Unknown message type');
    }
    if (messageType === 'text' && (typeof text !== 'string' || !text.trim() || text.length > 1000)) {
      throw new HttpError(400, 'กรอกข้อความ 1–1,000 ตัวอักษร');
    }
    event.message = {
      id: String(Date.now()), type: messageType,
      ...(messageType === 'text' ? { text } : mediaExamples[messageType]),
    };
  }
  payload.events.push(event);
  return payload;
}

export function createWebhookServer({
  secret, accessToken, desktopSecret, roomsFile, sendersFile, inboxFile, mode = 'mock', onEvent, loadImage = readDesktopImage,
  parseHistory = parseExportedHistory, profileGroupId, agentAllowSend = false, agentProviders, agentNow, secretaryOptions, driveOptions, workspacePublicUrl,
  preview = false, desktopSince = 0, agentSendScope, mcpEnv = {},
} = {}) {
  if (!['mock', 'line', 'line-profile'].includes(mode)) throw new Error('MODE must be mock, line, or line-profile');
  if (!Number.isSafeInteger(desktopSince)||desktopSince<0) throw new Error('LINE_DESKTOP_RECEIVE_AFTER must be an epoch millisecond timestamp');
  if (agentSendScope&&!validRoom(agentSendScope.account,agentSendScope.chat)) throw new Error('Invalid LINE_AGENT_SEND_ROOM');
  const mock = mode === 'mock';
  const profileOnly = mode === 'line-profile';
  if (!mock && (!secret || !accessToken)) {
    throw new Error('Set LINE_CHANNEL_SECRET and LINE_CHANNEL_ACCESS_TOKEN for ' + mode);
  }
  if (profileOnly && profileGroupId && !/^C[\da-f]{32}$/i.test(profileGroupId)) {
    throw new Error('LINE_PROFILE_GROUP_ID must be a Messaging API group ID');
  }
  const channelSecret = mock ? mockSecret : secret;
  const demoPage = mock ? readWebFile('index.html') : null;
  const desktopPage = mock && desktopSecret ? demoPage
    .replace(/<!-- simulator:start -->[\s\S]*?<!-- simulator:end -->/, '')
    .replaceAll('LINE Webhook Simulator', preview?'LINE WEBHOOK LOG · DEMO':'LINE WEBHOOK LOG') : null;
  const logStatus = preview
    ? '<p class="log-connection" data-state="preview"><strong>ข้อมูลจำลอง</strong> · หน้านี้ไม่ดึงข้อความจาก LINE จริง <a href="http://127.0.0.1:3034/">เปิด Webhook Log จริง</a></p>'
    : '<p id="log-connection" class="log-connection" role="status">กำลังตรวจการรับข้อมูลจาก LINE…</p>';
  const navigation = [
    ['/overview','ภาพรวม'], ['/','Webhook Log'], ['/library','คลังข้อมูลและไฟล์'], ['/members','สมาชิก'], ['/chats','แชตและสิทธิ์'],
    ['/secretary','เลขา'], ['/agent','คิว Agent'], ['/agent/settings','ตั้งค่า Agent'],
    ['/settings','ตั้งค่าระบบ'], ['/mcp/config','ตั้งค่า MCP'], ['/status','สถานะระบบ'], ['/architecture','แผนภาพระบบ'],
  ];
  const withNavigation = (page,current) => {
    const links = navigation.map(([path,label])=>
      `<a href="${path}" data-nav-path="${path}"${current===path?' aria-current="page"':''}>${label}</a>`).join('');
    const sidebar = '<link rel="stylesheet" href="/navigation.css"><a class="admin-skip" href="#admin-main">ไปยังเนื้อหา</a>'+
      '<div class="admin-sidebar"><div class="admin-brand"><span class="admin-mark" aria-hidden="true">L</span><div><strong>LINE CENTER</strong><span>หลังบ้าน</span></div></div>'+
      '<button type="button" class="admin-menu" aria-expanded="false" aria-controls="admin-menu-links">เมนู</button>'+
      '<nav id="admin-menu-links" class="shared-nav" aria-label="เมนูระบบ">'+links+'</nav></div><script src="/navigation.js"></script>';
    return page.replace(/<!-- page-nav:start -->[\s\S]*?<!-- page-nav:end -->/,'')
      .replace('<main>',sidebar+'<main id="admin-main" class="admin-main">');
  };
  const centerTabs = active => '<nav class="center-tabs" aria-label="มุมมอง LINE CENTER">'+
    [['log','Webhook Log','/'],['work','งานและปฏิทิน','/?view=work']].map(([key,label,href])=>
      `<a href="${href}" data-center-view="${key}"${active===key?' aria-current="page"':''}>${label}</a>`).join('')+'</nav>';
  const simulatorPage = demoPage?.replace(/<!-- rooms:start -->[\s\S]*?<!-- rooms:end -->/, '');
  const desktopSimulatorPage = desktopPage ? withNavigation(simulatorPage,'/simulator') : simulatorPage;
  const homePage = desktopPage ? withNavigation(desktopPage.replace(/<!-- rooms:start -->[\s\S]*?<!-- rooms:end -->/, '')
    .replaceAll('LINE WEBHOOK LOG','LINE CENTER')
    .replace('</header>','</header>'+centerTabs('log'))
    .replace('<!-- log-connection -->',logStatus),'/') : simulatorPage;
  const chatsPage = desktopPage ? withNavigation(desktopPage.replace(/<!-- inbox:start -->[\s\S]*?<!-- inbox:end -->/, '')
    .replace('<title>LINE WEBHOOK LOG</title>', '<title>ตรวจแชตและกลุ่ม | LINE WEBHOOK LOG</title>')
    .replace(/<h1>[^<]*<\/h1>/u,'<h1>ตรวจแชตและกลุ่ม</h1>'),'/chats') : null;
  const pending = new Set();
  const processed = new Map();
  const senderNames = createSenderNames(mock && desktopSecret ? sendersFile : undefined);
  const inbox = mock ? createInbox(inboxFile, desktopSecret ? { allowSend: agentAllowSend, now: agentNow, sendScope:agentSendScope,
    secretaryOptions: { now:agentNow,nameFor:row=>senderNames.display(row).sender?.name,...secretaryOptions },
  } : undefined) : null;
  const imageCache = new Map();
  const imageJobs = new Map();
  const roomRegistry = mock && desktopSecret ? createRoomRegistry(roomsFile) : null;
  const agent = inbox?.agent;
  const providers = agent ? agentProviders ?? createProviders() : null;
  const secretary = inbox?.secretary;
  const mcpConfig = roomRegistry && createMcpConfig({ env: mcpEnv, inboxFile, allowSend: agentAllowSend });
  const publicOrigin=workspacePublicUrl?new URL(workspacePublicUrl):null;
  if(publicOrigin&&(!['http:','https:'].includes(publicOrigin.protocol)||publicOrigin.username||publicOrigin.password||
      publicOrigin.pathname!=='/'||publicOrigin.search||publicOrigin.hash)) throw Error('WORKSPACE_PUBLIC_URL must be an HTTP(S) origin');
  const publishedBoards=()=>roomRegistry.snapshot().rooms.flatMap(room=>{
    const scoped={account:room.account,chat:room.chatRef};
    const board=secretary.publicBoard(scoped);
    return board?.enabled?[{id:board.publicId,title:board.title,room:scoped}]:[];
  });
  const workAssets=secretary?workspaceAssets():null;
  const publicWorkspace=secretary?createWorkspaceServer(
    ()=>publishedBoards().map(({id,title})=>({id,title})),
    id=>{
      const board=publishedBoards().find(row=>row.id===id);
      return board?{id:board.id,title:board.title,tasks:secretary.publicTasks(board.room),meetings:secretary.publicMeetings(board.room)}:null;
    },workAssets,
  ):null;
  const workPage=secretary?withNavigation(readWebFile('workspace.html')
    .replace('<html lang="th">','<html lang="th" data-center="work" data-theme="dark">')
    .replace(/<a class="skip"[\s\S]*?<main id="main">/,
      '<main><header><h1>LINE CENTER</h1></header>'+centerTabs('work')+
      '<div class="center-work-tools" id="main"><label class="board-picker" for="room">ห้อง LINE'+
      '<select id="room" aria-label="ห้อง LINE" disabled></select></label></div>'),'/'):null;
  const drive = secretary ? createGoogleDrive(driveOptions) : null;
  const agentWorker = agent ? startAgentWorker(agent,providers,(account,chat) => inbox.count(account,chat),{ secretary }) : null;
  const readPage = (file,path) => withNavigation(readWebFile(file),path);
  const agentPage = agent ? readPage('./agent.html','/agent') : null;
  const statusPage = agent ? readPage('./status.html','/status') : null;
  const secretaryPage = secretary ? readPage('./secretary.html','/secretary') : null;
  const secretaryScript = secretary ? readWebFile('secretary-ui.js') : null;
  const pageAssets = secretary ? new Map([
    ['/overview',['text/html',readPage('./center.html','/overview').replaceAll('@@PAGE@@','overview')]],
    ['/library',['text/html',readPage('./center.html','/library').replaceAll('@@PAGE@@','library')]],
    ['/members',['text/html',readPage('./center.html','/members').replaceAll('@@PAGE@@','members')]],
    ['/trace',['text/html',readPage('./center.html','/trace').replaceAll('@@PAGE@@','trace')]],
    ['/settings',['text/html',readPage('./center.html','/settings').replaceAll('@@PAGE@@','settings')]],
    ['/center.js',['text/javascript',readWebFile('center.js')]],
    ['/center.css',['text/css',readWebFile('center.css')]],
    ['/architecture',['text/html',readPage('./architecture.html','/architecture')]],
    ['/agent/settings',['text/html',readPage('./agent-settings.html','/agent/settings')]],
    ['/agent-settings.js',['text/javascript',readWebFile('agent-settings.js')]],
    ['/mcp/config',['text/html',readPage('./mcp-config.html','/mcp/config')]],
    ['/mcp-config.js',['text/javascript',readWebFile('mcp-config.js')]],
    ['/navigation.css',['text/css',readWebFile('navigation.css')]],
    ['/navigation.js',['text/javascript',readWebFile('navigation.js')]],
  ]) : null;
  let senderHeartbeat = null;
  const readStatus=async()=>{
    const {inventory,heartbeat,rooms}=roomRegistry.snapshot();
    const watched=rooms.filter(room=>room.enabled&&room.account===inventory?.account);
    return {
      watch:{online:!!heartbeat&&Date.now()-Date.parse(heartbeat)<150_000,verified:!!inventory?.account&&!inventory.error,
        checkedAt:inventory?.checkedAt??null,error:inventory?.error??null,lastPollAt:watched.map(room=>room.lastPollAt).filter(Boolean).sort().at(-1)??null,
        pollErrors:watched.filter(room=>room.pollError).length,roomCount:watched.length},
      agent:{...agentWorker.health(),openbotConfigured:providers.available.openbot,openbot:await providers.openbotHealth?.(),
        lastOpenBot:agent.lastOpenBot(),knowledgeEngine:'local-retrieval',groupEngine:'configured-provider'},
      sender:{enabled:agent.allowSend,online:!!senderHeartbeat&&Date.now()-senderHeartbeat<15_000,
        heartbeat:senderHeartbeat,lastSentAt:agent.lastSentAt()},
      queue:agent.status(),
    };
  };
  const centerApi=secretary?createCenterApi({inbox,rooms:roomRegistry,names:senderNames,loadImage,status:readStatus,readJson,json}):null;
  const findRoom = (account,chat) => validRoom(account,chat)
    ? roomRegistry.snapshot().rooms.find(room => room.account === account && room.chatRef === chat) : undefined;
  const isWatched = (account,chat,name,kind) => {
    const room = findRoom(account,chat);
    return !!room?.enabled && room.name === name && room.kind === kind;
  };
  if (inboxFile && inbox) {
    senderNames.learn(inbox.rememberedNames());
    senderNames.learnLinks(inbox.rememberedLinks());
  }

  async function inboxImage(url, request, response) {
    if (request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'เปิดรูปจากหน้าเว็บในเครื่อง');
    const ref = new URLSearchParams(url.slice('/media?'.length));
    const event = inbox.event(ref.get('account'), ref.get('chat'), ref.get('id'));
    if (event?.type !== 'image') throw new HttpError(404, 'ไม่พบรายการรูปภาพนี้');
    const key = JSON.stringify([event.accountId, event.chat.id, event.id]);
    const backup=inbox.center.file(event.accountId,event.chat.id,event.id);
    let image = backup?.bytes ? {bytes:Buffer.from(backup.bytes),mimeType:backup.mime}:imageCache.get(key);
    if (!image) {
      if (!imageJobs.has(key)) {
        if (imageJobs.size >= 2) throw new HttpError(503, 'กำลังเปิดรูปอื่นอยู่ ลองใหม่อีกครั้ง');
        imageJobs.set(key, Promise.resolve().then(() => loadImage(event)).finally(() => imageJobs.delete(key)));
      }
      try {
        image = await imageJobs.get(key);
      } catch {
        throw new HttpError(502, 'อ่านรูปจาก LINE Desktop ไม่สำเร็จ ลองใหม่อีกครั้ง');
      }
      if (!image?.bytes.length || !['image/png', 'image/jpeg'].includes(image.mimeType)) {
        throw new HttpError(404, 'ยังไม่มีรูปที่เปิดได้ในแคช LINE Desktop');
      }
      inbox.center.saveFile(event,image.bytes,image.mimeType);
      if (image.bytes.length <= 3 * 1024 * 1024) {
        imageCache.set(key, image);
        if (imageCache.size > 8) imageCache.delete(imageCache.keys().next().value);
      }
    }
    response.writeHead(200, {
      'content-type': image.mimeType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    });
    response.end(image.bytes);
  }

  function dispatch(records) {
    if (!onEvent) return;
    for (const record of records) {
      Promise.resolve().then(() => onEvent(record)).catch(() => console.error('Event integration failed'));
    }
  }

  async function lookUpGroupSender(record) {
    const { chat, sender } = record;
    if (chat.kind !== 'group' || !/^C[\da-f]{32}$/i.test(chat.id) ||
        (profileGroupId && chat.id !== profileGroupId)) return;
    if (!/^U[\da-f]{32}$/i.test(sender.id)) {
      dispatch([{ ...record, profileStatus: 'missing-user-id' }]);
      return;
    }
    let profileStatus = 'request-failed';
    try {
      const result = await fetch(`https://api.line.me/v2/bot/group/${chat.id}/member/${sender.id}`, {
        method: 'GET',
        headers: { authorization: 'Bearer ' + accessToken },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (result.ok) {
        const profile = await result.json();
        if (profile?.userId === sender.id && typeof profile.displayName === 'string' && profile.displayName.trim()) {
          sender.name = profile.displayName.trim();
        }
        profileStatus = sender.name ? 'found' : 'unverified-profile';
      } else {
        profileStatus = 'http-' + result.status;
        await result.body?.cancel();
      }
    } catch {
      // Report lookup failures locally so the operator can diagnose the test.
    }
    dispatch([{ ...record, profileStatus }]);
  }

  async function sendReply(event, text) {
    const id = event.webhookEventId;
    const now = Date.now();
    if (id && (pending.has(id) || processed.get(id) > now)) return;
    if (id) pending.add(id);
    try {
      const result = await fetch(replyUrl, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' },
        body: JSON.stringify({ replyToken: event.replyToken, messages: [{ type: 'text', text }] }),
        signal: AbortSignal.timeout(5000),
      });
      await result.body?.cancel();
      if (!result.ok) {
        console.error('LINE reply failed (HTTP %d)', result.status);
        return;
      }
      if (id) {
        processed.set(id, now + eventLifetime);
        while (processed.size > 10000) processed.delete(processed.keys().next().value);
      }
    } catch {
      console.error('LINE reply could not be delivered');
    } finally {
      if (id) pending.delete(id);
    }
  }

  const server = createServer({ requestTimeout: 15000 }, async (request, response) => {
    try {
      const { method, url } = request;
      if (mock && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(request.headers.host ?? '')) {
        throw new HttpError(403, 'Simulator requires a localhost address');
      }
      if (method === 'GET' && url === '/health') return json(response, 200, { ok: true, mode });
      const path = url.split('?')[0];
      const query = new URLSearchParams(url.split('?')[1]);
      if (centerApi && await centerApi.handle(request,response,path,query)) return;
      if (workPage && method === 'GET' && path === '/' && query.get('view') === 'work') {
        response.writeHead(200, {'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY'});
        return response.end(workPage);
      }
      if (workPage && method === 'GET' && path === '/api/line-center/work') {
        const account=query.get('account'), chat=query.get('chat');
        if (!account&&!chat) {
          const rooms=roomRegistry.snapshot().rooms.map(({account,chatRef,name,kind})=>({account,chat:chatRef,name,kind}));
          return json(response,200,{rooms});
        }
        const room=findRoom(account,chat);
        if (!room) throw new HttpError(404,'ไม่พบห้องในทะเบียน');
        return json(response,200,{title:room.name,...secretary.workDashboard({account,chat,kind:room.kind})});
      }
      if (mcpConfig && ['/mcp/config','/api/mcp/config'].includes(path)) {
        const localPeer = ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
        const origin = request.headers.origin;
        if (!localPeer || request.headers['sec-fetch-site'] === 'cross-site' ||
            (origin && origin !== 'http://' + request.headers.host)) {
          throw new HttpError(403,'เปิดหน้าตั้งค่า MCP จากเบราว์เซอร์บนเครื่องนี้');
        }
        if (path === '/api/mcp/config' && method === 'GET') {
          return json(response, 200, await mcpConfig.status());
        }
        if (path === '/api/mcp/config' && method === 'POST') {
          if (!mcpConfig.editable) throw new HttpError(409,'บันทึกค่าได้เมื่อหลังบ้านรันกับ LINE Desktop บน Windows');
          if (origin !== 'http://' + request.headers.host ||
              request.headers['content-type']?.split(';')[0] !== 'application/json') {
            throw new HttpError(403,'บันทึกจากหน้าตั้งค่า MCP บนเครื่องนี้');
          }
          return json(response, 200, await mcpConfig.save(await readJson(request, undefined, undefined, 32 * 1024)));
        }
      }
      if (publicWorkspace&&method==='GET'&&path==='/workspace') {
        const local=publicWorkspace.address();
        const target=publicOrigin?.origin??(local?`http://127.0.0.1:${local.port}`:null);
        if(!target) throw new HttpError(503,'ยังไม่ได้เปิดเว็บ CEO FLOW สำหรับเช็กงาน');
        const params=new URLSearchParams(url.split('?')[1]);
        const room=findRoom(params.get('account'),params.get('chat'));
        const board=room&&secretary.publicBoard({account:room.account,chat:room.chatRef});
        const destination=new URL('/',target);
        if(board?.enabled) destination.searchParams.set('board',board.publicId);
        response.writeHead(303,{location:destination.href,'cache-control':'no-store','referrer-policy':'no-referrer'});
        return response.end();
      }
      if (pageAssets&&method==='GET'&&path==='/favicon.ico') {
        response.writeHead(204);
        return response.end();
      }
      if (method==='GET'&&pageAssets?.has(path)) {
        const [type,body]=pageAssets.get(path);
        response.writeHead(200,{'content-type':type+'; charset=utf-8','cache-control':'no-store',
          'x-content-type-options':'nosniff','x-frame-options':'DENY'});
        return response.end(body);
      }
      if (method==='GET'&&workAssets?.has(path)) {
        const [type,body]=workAssets.get(path);
        response.writeHead(200,{'content-type':type.startsWith('font/')?type:type+'; charset=utf-8',
          'cache-control':'no-store','x-content-type-options':'nosniff'});
        return response.end(body);
      }
      if (secretary&&path==='/api/agent/settings'&&['GET','POST'].includes(method)) {
        if (request.headers['sec-fetch-site']==='cross-site'||(request.headers.origin&&
            request.headers.origin!=='http://'+request.headers.host)||
            (method==='POST'&&request.headers['content-type']?.split(';')[0]!=='application/json')) {
          throw new HttpError(403,'เปิดหน้าตั้งค่า Agent จากเครื่องนี้');
        }
        const filters=new URLSearchParams(url.split('?')[1]);
        const data=method==='POST'?await readJson(request):Object.fromEntries(filters);
        const room=data&&findRoom(data.account,data.chat);
        if (!room) throw new HttpError(404,'ไม่พบห้องในทะเบียน');
        const account=room.account,chat=room.chatRef;
        const scoped={account,chat,kind:room.kind};
        if (method==='GET') return json(response,200,{providers:providers.available,allowSend:agent.canSend(account,chat),
          policy:agent.getPolicy(account,chat),secretaryPolicy:secretary.policy(scoped),work:secretary.settings(scoped),
          background:agent.background(account,chat),documents:agent.documents(account,chat),driveConfigured:drive.configured,
          publicBoard:secretary.publicBoard(scoped)});
        if (data.action==='background') {
          if (typeof data.body!=='string'||data.body.length>8000) throw new HttpError(400,'บริบทต้องมีไม่เกิน 8,000 ตัวอักษร');
          agent.setBackground(account,chat,data.body.trim());
          return json(response,200,{ok:true});
        }
        if (['set-policy','set-work-settings','set-public-board'].includes(data.action)) {
          return json(response,200,await secretary.handle(scoped,data,agent));
        }
        if (['drive-test','drive-import'].includes(data.action)) {
          if (!secretary.settings(scoped).driveEnabled) throw new HttpError(403,'เปิด Google Drive สำหรับห้องนี้ก่อน');
          if (data.action==='drive-test') return json(response,200,await drive.check());
          const file=await drive.read(data.file);
          if (!secretary.settings(scoped).driveEnabled) throw new HttpError(403,'การนำเข้า Google Drive ถูกปิดสำหรับห้องนี้');
          try { return json(response,201,{id:agent.addDocument(account,chat,file,file.id),title:file.title}); }
          catch(error) {
            if (!['invalid-document','document-limit'].includes(error.message)) throw error;
            throw new HttpError(400,'เอกสารไม่ครบหรือห้องมีเอกสารเต็มแล้ว');
          }
        }
        throw new HttpError(400,'ไม่รองรับการตั้งค่านี้');
      }
      if (secretary && method === 'GET' && path === '/secretary') {
        response.writeHead(200, { 'content-type':'text/html; charset=utf-8','cache-control':'no-store',
          'x-content-type-options':'nosniff','x-frame-options':'DENY' });
        return response.end(secretaryPage);
      }
      if (secretary && method === 'GET' && path === '/secretary-ui.js') {
        response.writeHead(200, { 'content-type':'text/javascript; charset=utf-8','cache-control':'no-store',
          'x-content-type-options':'nosniff' });
        return response.end(secretaryScript);
      }
      if (secretary && path === '/api/secretary' && ['GET','POST'].includes(method)) {
        const filters = new URLSearchParams(url.split('?')[1]);
        if (request.headers['sec-fetch-site'] === 'cross-site' || (request.headers.origin &&
            request.headers.origin !== 'http://' + request.headers.host) ||
            (method === 'POST' && request.headers['content-type']?.split(';')[0] !== 'application/json')) {
          throw new HttpError(403,'เปิดหน้าเลขาจากเครื่องนี้');
        }
        const data=method==='POST' ? await readJson(request,undefined,undefined,730*1024)
          : {account:filters.get('account'),chat:filters.get('chat')};
        const room=data && findRoom(data.account,data.chat);
        if (!room) throw new HttpError(404,'ไม่พบห้องในทะเบียน');
        const scoped={account:room.account,chat:room.chatRef,kind:room.kind};
        if (method==='GET') return json(response,200,{...secretary.snapshot(scoped),
          agentPolicy:agent.getPolicy(room.account,room.chatRef),sendEnabled:agent.canSend(room.account,room.chatRef),watched:room.enabled});
        const result = await secretary.handle(scoped,data,agent);
        if (data.action==='agent-draft') agentWorker.wake();
        return json(response,200,result);
      }
      if (agent && method === 'GET' && path === '/agent') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
        return response.end(agentPage);
      }
      if (agent && method === 'GET' && path === '/status') {
        response.writeHead(200, { 'content-type':'text/html; charset=utf-8', 'cache-control':'no-store',
          'x-content-type-options':'nosniff', 'x-frame-options':'DENY' });
        return response.end(statusPage);
      }
      if (agent && method === 'GET' && path === '/api/status') {
        return json(response,200,await readStatus());
      }
      if (agent && path === '/api/agent/outbox' && method === 'POST') {
        const data = await readJson(request,desktopSecret,'x-desktop-signature');
        if (data?.action === 'claim') {
          if (agent.allowSend) senderHeartbeat = Date.now();
          const { inventory } = roomRegistry.snapshot();
          if (!inventory?.account || inventory.error || Date.now()-Date.parse(inventory.checkedAt)>360_000 ||
              (agentSendScope && agentSendScope.account!==inventory.account)) {
            return json(response,200,{job:null,waiting:'line-inventory'});
          }
          return json(response,200,{ job: agent.claimSend(isWatched) });
        }
        if (data?.action === 'receipt' && agent.finishSend(data)) return json(response,200,{ ok: true });
        throw new HttpError(409,'Invalid or stale outbound receipt');
      }
      if (agent && path === '/api/agent' && method === 'GET') {
        const filters = new URLSearchParams(url.split('?')[1]);
        const account = filters.get('account'), chat = filters.get('chat');
        if ((account || chat) && !findRoom(account,chat)) throw new HttpError(404,'ไม่พบห้องในทะเบียน');
        return json(response,200,{ providers: providers.available, allowSend: account&&chat?agent.canSend(account,chat):agent.allowSend,
          health: { ...agentWorker.health(), senderHeartbeat }, status: agent.status(), ...(account && chat ? {
            policy: agent.getPolicy(account,chat), jobs: agent.jobs(account,chat), documents: agent.documents(account,chat),
          } : {}) });
      }
      if (agent && path === '/api/agent' && method === 'POST') {
        if (request.headers['sec-fetch-site'] === 'cross-site' || (request.headers.origin &&
            request.headers.origin !== 'http://' + request.headers.host) ||
            request.headers['content-type']?.split(';')[0] !== 'application/json') {
          throw new HttpError(403,'เปิดหน้า Agent จากเครื่องนี้');
        }
        const data = await readJson(request);
        if (!data || !findRoom(data.account,data.chat)) throw new HttpError(404,'ไม่พบห้องในทะเบียน');
        const { account,chat } = data;
        switch (data.action) {
          case 'policy': {
            if (!Object.hasOwn(providers.available,data.provider) || (data.mode !== 'off' && !providers.available[data.provider])) {
              throw new HttpError(400,'ตัวประมวลผล AI ยังไม่พร้อม');
            }
            try {
              return json(response,200,{ policy: agent.configure(account,chat,data) });
            } catch (error) {
              if (error.message !== 'invalid-policy') throw error;
              throw new HttpError(400,'การตั้งค่าห้องไม่ถูกต้อง');
            }
          }
          case 'add-document': {
            try {
              return json(response,201,{ id: agent.addDocument(account,chat,data) });
            } catch (error) {
              if (!['invalid-document','document-limit'].includes(error.message)) throw error;
              throw new HttpError(400,'เอกสารไม่ครบหรือห้องมีเอกสารเต็มแล้ว');
            }
          }
          case 'remove-document':
            if (typeof data.id === 'string' && agent.removeDocument(account,chat,data.id)) return json(response,200,{ ok: true });
            break;
          case 'draft': {
            const event = typeof data.eventId === 'string' ? inbox.event(account,chat,data.eventId) : null;
            if (event && agent.enqueue(event,{ forceDraft: true })) {
              agentWorker.wake();
              return json(response,202,{ ok: true });
            }
            break;
          }
          case 'approve':
            if (typeof data.id === 'string' && agent.approve(data.id,account,chat)) return json(response,200,{ ok: true });
            break;
          case 'retry-ai':
          case 'retry-send': {
            const phase = data.action==='retry-ai' ? 'ai' : 'send';
            const policy = agent.getPolicy(account,chat);
            if (typeof data.id === 'string' && providers.available[policy.provider] && agent.retry(data.id,account,chat,phase)) {
              if (phase==='ai') agentWorker.wake();
              return json(response,202,{ok:true});
            }
            break;
          }
          case 'resolve-send':
            if (typeof data.id === 'string' && agent.resolveSend(data.id,account,chat,data.recorded)) return json(response,200,{ ok: true });
            break;
        }
        throw new HttpError(409,'ทำรายการไม่ได้จากสถานะปัจจุบัน');
      }
      if (mock && method === 'GET' && (url === '/events' || url?.startsWith('/events?'))) {
        const filters = new URLSearchParams(url.split('?')[1]);
        const account = filters.get('account');
        const chat = filters.get('chat');
        const token = filters.get('before')?.split('.').map(Number);
        const before = token?.length === 2 && token.every(Number.isSafeInteger) ? token : undefined;
        const page = inbox.page({ account, chat, before, limit: account && chat ? 100 : 200 });
        return json(response, 200, {
          events: page.events.map(record => {
            const display = senderNames.display(record);
            const agentJob = record.id && validRoom(record.accountId,record.chat.id)
              ? agent?.event(record.accountId,record.chat.id,record.id) : null;
            return agentJob ? { ...display, agent: agentJob } : display;
          }),
          next: account && chat && page.next ? page.next.join('.') : null,
        });
      }
      if (roomRegistry && method === 'POST' && url === '/senders/history') {
        if (request.headers['sec-fetch-site'] === 'cross-site' ||
            request.headers['content-type']?.split(';')[0] !== 'application/json') {
          throw new HttpError(403, 'เปิดหน้า log จากเครื่องนี้');
        }
        const data = await readJson(request);
        if (typeof data?.text !== 'string' || !data.text.trim() ||
            typeof data.timezone !== 'string' || typeof data.account !== 'string' || typeof data.chat !== 'string') {
          throw new HttpError(400, 'ต้องเลือกห้องและไฟล์ TXT ที่ต้องการตรวจ');
        }
        let parsed;
        try {
          new Intl.DateTimeFormat('en', { timeZone: data.timezone });
          parsed = await parseHistory(data.text);
        } catch {
          throw new HttpError(400, 'อ่านไฟล์ประวัติ LINE ไม่สำเร็จ');
        }
        const records = inbox.page({ account: data.account, chat: data.chat, limit: 4000 }).events;
        const candidates = matchHistoryNames(records.map(record => senderNames.display(record)), parsed.messages, data);
        return json(response, 200, { candidates, parsedCount: parsed.messages.length });
      }
      if (roomRegistry && method === 'POST' && url === '/senders/alias') {
        if (request.headers['sec-fetch-site'] === 'cross-site' ||
            request.headers['content-type']?.split(';')[0] !== 'application/json') {
          throw new HttpError(403, 'เปิดหน้า log จากเครื่องนี้');
        }
        const data = await readJson(request);
        const record = typeof data?.account === 'string' && typeof data.sender === 'string'
          ? inbox.sender(data.account, data.sender) : null;
        if (!record || !senderNames.setAlias(record, data.alias)) throw new HttpError(400, 'แก้ชื่อผู้ส่งไม่ได้');
        return json(response, 200, { ok: true });
      }
      if (mock && method === 'GET' && url?.startsWith('/sticker/check?')) {
        if (request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'ตรวจรหัสจากหน้าเว็บในเครื่อง');
        const ids = new URLSearchParams(url.slice('/sticker/check?'.length));
        const verified = await verifySticker(ids.get('package'), ids.get('sticker'));
        if (!verified) throw new HttpError(400, 'รหัสสติกเกอร์ไม่ครบหรือไม่ถูกต้อง');
        return json(response, 200, verified);
      }
      if (roomRegistry && method === 'GET' && url?.startsWith('/media?')) {
        return await inboxImage(url, request, response);
      }
      if (roomRegistry && url === '/rooms') {
        if (method === 'GET') return json(response, 200, roomRegistry.snapshot());
        if (method === 'POST') {
          if (request.headers['sec-fetch-site'] === 'cross-site' ||
              request.headers['content-type']?.split(';')[0] !== 'application/json') {
            throw new HttpError(403, 'Open the LINE inbox locally');
          }
          if (!roomRegistry.configure(await readJson(request))) throw new HttpError(400, 'Invalid room change');
          return json(response, 200, roomRegistry.snapshot());
        }
      }
      if (roomRegistry && method === 'POST' && url === '/rooms/bridge') {
        const body = await readJson(request, desktopSecret, 'x-desktop-signature');
        return json(response, 200, roomRegistry.update(body));
      }
      if (roomRegistry && method === 'POST' && url === '/senders/evidence') {
        const body = await readJson(request, desktopSecret, 'x-desktop-signature');
        const room = roomRegistry.snapshot().rooms.find(item => item.enabled &&
          item.account === body?.account && item.chatRef === body?.chat);
        if (!room || !Array.isArray(body.rows) || body.rows.length > 100) throw new HttpError(400, 'Invalid sender evidence scope');
        const links = body.rows.flatMap(row => linkedNames(row).map(link => ({
          ...link, source: link.source === 'mention' ? 'history-mention' : link.source,
          account: room.account, author: row.senderRef,
        })));
        inbox.saveLinks(links);
        senderNames.learnLinks(links);
        return json(response, 200, { accepted: links.length });
      }
      if (mock && method === 'GET' && (path === '/' || path === '/simulator' || (path === '/chats' && chatsPage))) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return response.end(path === '/chats' ? chatsPage : path === '/' ? homePage : desktopSimulatorPage);
      }
      if (mock && method === 'GET' && url === '/fonts/PixelifySans.ttf') {
        response.writeHead(200, { 'content-type': 'font/ttf', 'cache-control': 'public, max-age=86400' });
        return response.end(readFileSync(new URL('../fonts/PixelifySans.ttf', import.meta.url)));
      }
      if (mock && method === 'POST' && url === '/simulate') {
        if (request.headers['sec-fetch-site'] === 'cross-site') {
          throw new HttpError(403, 'Open the simulator locally');
        }
        const sample = await readJson(request);
        const payload = mockPayload(sample);
        const body = JSON.stringify(payload);
        const port = request.socket.localPort;
        const webhook = await fetch('http://127.0.0.1:' + port + '/webhook', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-line-signature': sample.scenario === 'invalid-signature'
              ? 'invalid' : signature(body, channelSecret),
          },
          body,
          signal: AbortSignal.timeout(5000),
        });
        return json(response, 200, {
          webhookStatus: webhook.status,
          response: await webhook.json(),
          payload,
        });
      }
      if (method === 'POST' && url === '/webhook') {
        if (request.headers['x-desktop-signature'] !== undefined) {
          if (!mock || !desktopSecret) throw new HttpError(404, 'Desktop bridge is disabled');
          const body = await readJson(request, desktopSecret, 'x-desktop-signature');
          let normalized;
          try {
            normalized = desktopEvents(body).filter(record=>!desktopSince||record.time>=desktopSince);
          } catch {
            throw new HttpError(400, 'Invalid LINE Desktop MCP result');
          }
          const room = findRoom(body.ownSenderRef,body.chatRef);
          const accepted = inbox.save(normalized, { live: body.delivery === 'live' && !!room?.enabled &&
            room.name === body.chatName && room.kind === body.chatIdentity?.kind });
          senderNames.learn(normalized);
          senderNames.learnLinks(normalized.flatMap(record => (record.linkedNames ?? []).map(link => ({
            ...link, account: record.accountId, author: record.sender.id,
          }))));
          roomRegistry.received(body, normalized);
          agentWorker.wake();
          return json(response, 200, { ok: true, accepted, received: normalized.length });
        }
        const payload = await readJson(request, channelSecret);
        if (!Array.isArray(payload?.events) || payload.events.some(event => (
          !event || typeof event !== 'object' || typeof event.type !== 'string' ||
          (event.type === 'message' && event.message?.type === 'text' && typeof event.message.text !== 'string')
        ))) {
          throw new HttpError(400, 'Invalid events array');
        }
        if (profileOnly) {
          json(response, 200, { ok: true });
          for (const event of payload.events) {
            if (event.type === 'message') void lookUpGroupSender(lineEvent(payload.destination, event, 'line-oa'));
          }
          return;
        }
        const replies = [];
        for (const event of payload.events) {
          const text = replyFor(event);
          if (text) replies.push({ event, text });
        }
        const normalized = payload.events.map(event => lineEvent(payload.destination, event, mock ? 'line-simulator' : 'line-oa'));
        if (mock) {
          inbox.save(normalized);
          return json(response, 200, {
            ok: true,
            received: payload.events.length,
            events: normalized,
            replies: replies.map(({ event, text }) => ({
              userId: event.source.userId,
              messages: [{ type: 'text', text }],
            })),
          });
        }
        json(response, 200, { ok: true });
        dispatch(normalized);
        for (const { event, text } of replies) void sendReply(event, text);
        return;
      }
      throw new HttpError(404, 'Not found');
    } catch (error) {
      if (!(error instanceof HttpError) && !(error instanceof SecretaryError) &&
          !(error instanceof DriveError) && !(error instanceof McpConfigError)) console.error('Webhook request failed');
      if (!response.headersSent && !response.destroyed) {
        json(response, error.status ?? 500, { error: error.status ? error.message : 'Internal server error' });
      }
    }
  });
  if (inbox) server.once('close', () => {
    publicWorkspace?.close();
    if (agentWorker) void Promise.all([agentWorker.stop(),centerApi.stop()]).then(() => inbox.close());
    else inbox.close();
  });
  server.publicWorkspace=publicWorkspace;
  return server;
}

export function runServer() {
  const { mode,port,workspacePort,allowSend,sendScope:agentSendScope,warnings } = readRuntimeEnv();
  for (const warning of warnings) console.warn(warning);
  const host = mode === 'mock' ? '127.0.0.1' : process.env.HOST ?? '127.0.0.1';
  const server = createWebhookServer({
    mode,
    secret: process.env.LINE_CHANNEL_SECRET,
    accessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN,
    desktopSecret: process.env.LINE_DESKTOP_BRIDGE_SECRET,
    roomsFile: process.env.LINE_DESKTOP_ROOMS_FILE,
    sendersFile: process.env.LINE_DESKTOP_SENDERS_FILE,
    inboxFile: process.env.LINE_DESKTOP_INBOX_FILE,
    mcpEnv: process.env,
    profileGroupId: process.env.LINE_PROFILE_GROUP_ID,
    agentAllowSend: allowSend,agentSendScope,
    workspacePublicUrl: process.env.WORKSPACE_PUBLIC_URL,
    desktopSince: Number(process.env.LINE_DESKTOP_RECEIVE_AFTER ?? 0),
    onEvent: mode === 'line-profile' ? record => {
      console.log(JSON.stringify({
        status: record.profileStatus,
        messageId: record.content.messageId,
        displayName: record.sender.name,
      }));
    } : undefined,
  });
  if(workspacePort!==null) {
    server.publicWorkspace.listen(workspacePort,'127.0.0.1',()=>console.log('CEO FLOW at http://127.0.0.1:%d',workspacePort));
  }
  server.listen(port, host, () => {
    console.log('LINE webhook (%s) listening at http://%s:%d', mode, host, server.address().port);
  });
}
