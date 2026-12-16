import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopMcpVersion, readDesktopMcpPackage } from './mcp-config.mjs';

const cacheDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' });

async function withMcp(task) {
  const root = resolve(process.env.LINE_MCP_DIR ?? '.');
  const info = await readDesktopMcpPackage(root);
  if (info.version !== desktopMcpVersion) throw new Error(`LINE_MCP_DIR must contain LINE Desktop MCP v${desktopMcpVersion}`);
  const entry = join(root, 'src', 'server.js');
  const env = { ...process.env, LINE_MCP_EXTENSIONS: '1' };
  delete env.LINE_DESKTOP_BRIDGE_SECRET;
  delete env.LINE_CHANNEL_SECRET;
  delete env.LINE_CHANNEL_ACCESS_TOKEN;
  const child = spawn(process.env.LINE_MCP_NODE ?? process.execPath, [entry], {
    cwd: dirname(entry),
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 0;
  const rejectPending = error => {
    for (const request of pending.values()) request.reject(error);
  };
  child.on('error', rejectPending);
  child.stdin.on('error', rejectPending);
  child.on('exit', () => rejectPending(new Error('LINE Desktop MCP exited')));
  lines.on('line', line => {
    try {
      const response = JSON.parse(line);
      const request = pending.get(response.id);
      if (response.error) request?.reject(new Error('MCP RPC error ' + response.error.code));
      else request?.resolve(response.result);
    } catch {
      rejectPending(new Error('Invalid MCP stdio response'));
    }
  });

  async function rpc(method, params, timeoutMs = 30000) {
    const id = ++nextId;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new Error('MCP timed out: ' + method)), timeoutMs);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }

  try {
    const info = await rpc('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'line-webhook-bridge', version: '1.0.0' },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const callResult = async (name, args) => {
      const response = await rpc('tools/call', { name, arguments: args }, 330000);
      const value = JSON.parse(response.content[0].text);
      if (response.isError) {
        const error = new Error(name + ': ' + (value.code ?? 'tool error'));
        error.code = value.code;
        error.sendStatus = value.details?.status ?? value.status ??
          ((name === 'send_message_auto' || name === 'send_file_auto') && value.operationMayHaveCompleted === false ? 'NOT_SENT' : undefined);
        throw error;
      }
      return { value, content: response.content };
    };
    const call = async (name, args) => (await callResult(name, args)).value;
    return await task({ info, rpc, call, callResult });
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

export async function readDesktopImage(event) {
  const { chat, accountId, id, time } = event;
  if (!chat.name || !['group', 'direct'].includes(chat.kind) || !Number.isFinite(time) ||
      !/^message:[0-9a-f]{24}$/.test(id)) return null;
  const day = cacheDate.format(time);
  return withMcp(async ({ callResult }) => {
    let cursor;
    for (let page = 0; page < 10; page++) {
      const { value, content } = await callResult('get_line_local_messages', {
        chatName: chat.name, chatType: chat.kind, dateFrom: day, dateTo: day, messageLimit: 200,
        expectedChatRef: chat.id, expectedOwnSenderRef: accountId,
        mediaMode: 'preview', mediaSourceRefs: [id], ...(cursor ? { cursor } : {}),
      });
      if (!value.ok || value.chatRef !== chat.id || value.ownSenderRef !== accountId) return null;
      const row = value.messages.find(message => message.sourceRef === id);
      if (row) {
        const image = content[row.media?.imageContentIndex];
        if (image?.type !== 'image' || !['image/png', 'image/jpeg'].includes(image.mimeType) ||
            typeof image.data !== 'string' || image.data.length > 12 * 1024 * 1024) return null;
        return { mimeType: image.mimeType, bytes: Buffer.from(image.data, 'base64') };
      }
      cursor = value.pagination?.nextCursor;
      if (!cursor) return null;
    }
    return null;
  });
}

function desktopClient() {
  const secret = process.env.LINE_DESKTOP_BRIDGE_SECRET;
  if (!secret) throw new Error('Set LINE_DESKTOP_BRIDGE_SECRET in both processes');
  const base = 'http://127.0.0.1:' + Number(process.env.PORT ?? 3000);
  return async (path, value) => {
    const body = JSON.stringify(value);
    const response = await fetch(base + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-desktop-signature': createHmac('sha256', secret).update(body).digest('base64'),
      },
      body, signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Webhook HTTP ' + response.status);
    return response.json();
  };
}

function memberMentions(message) {
  return ['recognized_members', 'recognized_mixed', 'recognized_all'].includes(message.mentions?.state)
    ? message.mentions.tokens.map(token => ({
      memberRef: token.memberRef, label: token.text?.length <= 81 ? token.text : null,
      startUtf16:token.startUtf16,endUtf16:token.endUtf16,
      profile: token.identityResolved === true && token.displayName?.length <= 80 ? token.displayName : null,
    })) : [];
}

async function publish(post, result, includeOwn, delivery = 'history') {
  if (!result.ok || !result.ownSenderRef || !result.chatRef) throw new Error('LINE Desktop identity unavailable');
  const page = {
    chatName: result.chatName, chatRef: result.chatRef, chatIdentity: { kind: result.chatIdentity?.kind },
    ownSenderRef: result.ownSenderRef, includeOwn, delivery, messages: result.messages.map(message => ({
      sourceRef: message.sourceRef, sourceMessageId: message.sourceMessageId, sender: message.sender,
      senderRef: message.senderRef, sourceTimestamp: message.sourceTimestamp, text: message.text?.slice(0, 2000),
      contentType: message.contentType, media: {
        state: message.media?.state, mediaType: message.media?.mediaType, fileName: message.media?.fileName,
        declaredFileBytes: message.media?.declaredFileBytes, sticker: message.media?.sticker,
        flex: message.contentType === 22 && message.media?.metadata?.keys?.includes('FLEX_JSON'),
      },
      mentions: memberMentions(message),
    })),
  };
  const { messages, ...identity } = page;
  let batch = [];
  let bytes = 0;
  const totals = { accepted: 0, received: 0 };
  async function send() {
    const response = await post('/webhook', { ...identity, messages: batch });
    totals.accepted += response.accepted;
    totals.received += response.received;
    batch = [];
    bytes = 0;
  }
  for (const message of messages) {
    const size = Buffer.byteLength(JSON.stringify(message)) + 1;
    if (batch.length && bytes + size > 180 * 1024) await send();
    batch.push(message);
    bytes += size;
  }
  if (batch.length || !messages.length) await send();
  return totals;
}

async function backfillRooms() {
  const post = desktopClient();
  for (;;) {
    try {
      const { watchers } = await post('/rooms/bridge', { type: 'heartbeat' });
      const to = cacheDate.format();
      const from = cacheDate.format(Date.now() - 29 * 86400000);
      const pending = watchers.filter(room => {
        const history = room.history;
        return !history || ((history.nameEvidenceVersion !== 1 || (history.status !== 'done' && history.status !== 'empty')) &&
          (history.status !== 'error' || Date.now() - Date.parse(history.updatedAt) >= 120000));
      });
      for (const room of pending) {
        const scope = { type: 'history', id: room.id, from, to, nameEvidenceVersion: 1 };
        let count = 0;
        let pages = 0;
        try {
          const plan = await post('/rooms/bridge', { ...scope, status: 'reading' });
          if (!plan.watchers.some(watcher => watcher.id === room.id)) {
            await post('/rooms/bridge', { ...scope, status: 'paused' });
            continue;
          }
          await withMcp(async ({ call }) => {
            const cursors = new Set();
            let cursor;
            do {
              const result = await call('get_line_local_messages', {
                chatName: room.name, chatType: room.kind, dateFrom: from, dateTo: to,
                messageLimit: 400, mediaMode: 'metadata', expectedChatRef: room.chatRef,
                expectedOwnSenderRef: room.account, ...(cursor ? { cursor } : {}),
              });
              if (!result.ok || result.chatRef !== room.chatRef || result.ownSenderRef !== room.account) {
                throw new Error('LINE Desktop identity unavailable');
              }
              pages++;
              for (let offset = 0; offset < result.messages.length; offset += 20) {
                const records = result.messages.slice(offset, offset + 20);
                await publish(post, { ...result, messages: records }, true);
                count += records.length;
              }
              cursor = result.pagination?.nextCursor;
              if ((result.pagination?.hasMore && !cursor) || (cursor && cursors.has(cursor))) {
                throw new Error('History pagination did not advance');
              }
              if (cursor) {
                cursors.add(cursor);
                const status = await post('/rooms/bridge', { ...scope, status: 'reading', count, pages });
                if (!status.watchers.some(watcher => watcher.id === room.id)) {
                  await post('/rooms/bridge', { ...scope, status: 'paused', count, pages });
                  return;
                }
              }
            } while (cursor);
            await post('/rooms/bridge', { ...scope, status: count ? 'done' : 'empty', count, pages });
          });
        } catch (error) {
          await post('/rooms/bridge', { ...scope, status: 'error', count, pages, error: error.message });
        }
      }
      if (pending.length) console.log('History rooms processed:', pending.length);
    } catch (error) {
      console.error(error.message);
    }
    await delay(20000);
  }
}

async function learnOlderNames(windowCount = 3, crossRoom = false) {
  if (!Number.isInteger(windowCount) || windowCount < 1 || windowCount > 6) throw new Error('Use 1–6 older history windows');
  const post = desktopClient();
  const base = 'http://127.0.0.1:' + Number(process.env.PORT ?? 3000);
  const plan = await post('/rooms/bridge', { type: 'heartbeat' });
  const missing = new Map();
  const workspace = [];
  for (const room of plan.watchers) {
    let before;
    let needed = false;
    do {
      const params = new URLSearchParams({ account: room.account, chat: room.chatRef, before: before ?? '' });
      const response = await fetch(base + '/events?' + params, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('Could not read local room coverage');
      const page = await response.json();
      for (const row of page.events) {
        if (row.sender.own || row.sender.name || !row.sender.id) continue;
        if (!missing.has(room.account)) missing.set(room.account, new Set());
        missing.get(room.account).add(row.sender.id);
        needed = true;
      }
      before = page.next;
    } while (before);
    if (needed !== crossRoom) workspace.push(room);
  }

  const day = 86400000;
  let found = 0;
  let errors = 0;
  const possibleFields = new Set();
  for (let window = 0; window < windowCount; window++) {
    let checked = 0;
    for (const room of workspace) {
      const firstDay = room.history?.from ? Date.parse(room.history.from + 'T00:00:00Z') : Date.now() - 29 * day;
      const end = firstDay - (1 + window * 30) * day;
      const dateFrom = new Date(end - 29 * day).toISOString().slice(0, 10);
      const dateTo = new Date(end).toISOString().slice(0, 10);
      try {
        await withMcp(async ({ call }) => {
          const cursors = new Set();
          const targets = missing.get(room.account);
          let cursor;
          do {
            const result = await call('get_line_local_messages', {
              chatName: room.name, chatType: room.kind, dateFrom, dateTo, messageLimit: 800, mediaMode: 'metadata',
              expectedChatRef: room.chatRef, expectedOwnSenderRef: room.account, ...(cursor ? { cursor } : {}),
            });
            if (!result.ok || result.chatRef !== room.chatRef || result.ownSenderRef !== room.account) {
              throw new Error('LINE Desktop identity unavailable');
            }
            const rows = result.messages.flatMap(message => {
              if (targets.has(message.senderRef)) {
                for (const key of message.media?.metadata?.keys ?? []) {
                  if (/sender|display.?name|profile|member.?name/i.test(key)) possibleFields.add(key);
                }
              }
              const mentions = memberMentions(message).filter(item => targets.has(item.memberRef));
              return mentions.length ? [{ senderRef: message.senderRef, mentions }] : [];
            });
            for (let offset = 0; offset < rows.length; offset += 10) {
              const saved = await post('/senders/evidence', {
                account: room.account, chat: room.chatRef, rows: rows.slice(offset, offset + 10),
              });
              found += saved.accepted;
            }
            cursor = result.pagination?.nextCursor;
            if ((result.pagination?.hasMore && !cursor) || (cursor && cursors.has(cursor))) {
              throw new Error('Older history pagination did not advance');
            }
            if (cursor) cursors.add(cursor);
          } while (cursor);
        });
      } catch (error) {
        errors++;
        console.error(error.message);
      }
      checked++;
      if (checked % 5 === 0) console.log('Older window:', window + 1, '| rooms:', checked, '/', workspace.length, '| evidence:', found);
    }
    console.log('Older window complete:', window + 1, '| rooms:', checked, '| cumulative errors:', errors);
  }
  console.log('Older history summary:', JSON.stringify({
    rooms: workspace.length, windows: windowCount, crossRoom, found, errors, possibleSenderFieldCount: possibleFields.size,
  }));
}

async function manageRooms(initialRoom) {
  const post = desktopClient();
  let account;
  let checkedAt = 0;
  do {
    try {
      await withMcp(async ({ call }) => {
        let plan = await post('/rooms/bridge', { type: 'heartbeat' });
        if (plan.inventoryRequired || Date.now() - checkedAt >= 300000) {
          const inventory = await call('list_line_recent_chats', { days: 30, limit: 50 });
          if (!inventory.ok || !inventory.ownSenderRef || !Array.isArray(inventory.chats)) {
            throw new Error('LINE chat inventory unavailable');
          }
          account = inventory.ownSenderRef;
          plan = await post('/rooms/bridge', {
            type: 'inventory', account, days: inventory.days, chats: inventory.chats,
            hasMore: inventory.hasMore, warnings: inventory.warnings,
          });
          checkedAt = Date.now();
          console.log('Room inventory:', inventory.chats.length, '| more:', !!inventory.hasMore);
        }
        if (initialRoom) {
          await post('/rooms', { action: 'find', name: initialRoom });
          plan = await post('/rooms/bridge', { type: 'heartbeat' });
        }
        for (const name of plan.lookups) {
          try {
            const result = await call('list_line_chat_candidates', { chatName: name, limit: 20 });
            if (result.ownSenderRef !== account) throw new Error('LINE account changed');
            plan = await post('/rooms/bridge', {
              type: 'lookup', name, account, chats: result.candidates ?? [],
            });
            if (name === initialRoom) {
              const groups = (result.candidates ?? []).filter(item => item.existingChat && item.chatType === 'group');
              if (groups.length !== 1 || result.hasMore) throw new Error('Initial group identity is ambiguous');
              await post('/rooms', { action: 'watch', id: account + '/' + groups[0].chatRef, enabled: true });
              plan = await post('/rooms/bridge', { type: 'heartbeat' });
              initialRoom = null;
            }
          } catch (error) {
            plan = await post('/rooms/bridge', { type: 'lookup', name, account, chats: [], error: true });
            console.error(error.message);
          }
        }
        let accepted = 0;
        const today = cacheDate.format();
        for (const room of plan.watchers) {
          try {
            const result = await call('get_line_local_messages', {
              chatName: room.name, chatType: room.kind, dateFrom: today, dateTo: today,
              messageLimit: 30, mediaMode: 'metadata', expectedChatRef: room.chatRef,
              expectedOwnSenderRef: room.account,
            });
            accepted += (await publish(post, result, true, 'live')).accepted;
            await post('/rooms/bridge', { type: 'poll', id: room.id });
          } catch (error) {
            await post('/rooms/bridge', { type: 'poll', id: room.id, error: error.message });
          }
        }
        console.log('Watched rooms:', plan.watchers.length, '| newly displayed:', accepted);
      });
    } catch (error) {
      console.error(error.message);
      checkedAt = 0;
      try {
        await post('/rooms/bridge', { type: 'inventory', account, days: 30, chats: [], error: error.message });
      } catch {
        // Recover on the next poll if the listener is unavailable.
      }
    }
    await delay(30000);
  } while (true);
}

function isLocalFilePath(path) {
  return /^[A-Za-z]:[\\/][^:]+$/u.test(path)
    || (process.platform !== 'win32' && path.startsWith('/') && !path.startsWith('//'));
}

export function parseAgentDelivery(answer) {
  const files = [];
  const textLines = [];
  for (const line of String(answer ?? '').split(/\r?\n/)) {
    const match = line.match(/^\s*\[LINE_FILE\]\s+(.+?)\s*$/i);
    if (match) {
      const candidate = match[1].replace(/^["'`]|["'`]$/g, '').trim();
      if (isLocalFilePath(candidate) && !files.includes(candidate) && files.length < 5) files.push(candidate);
      continue;
    }
    textLines.push(line);
  }
  return { text: textLines.join('\n').trim(), files };
}

async function approvedAttachments(files, directory) {
  if (!files.length) return [];
  if (!directory || !isLocalFilePath(directory) || !isAbsolute(directory)) return null;
  const root = await realpath(directory);
  if (!isLocalFilePath(root) || !(await stat(root)).isDirectory()) return null;
  const approved = new Set();
  const inside = file => {
    const location = relative(root, file);
    return location && location !== '..' && !location.startsWith('..' + sep) && !isAbsolute(location);
  };
  for (const candidate of files) {
    if (!isAbsolute(candidate) || !inside(resolve(candidate))) return null;
    const file = await realpath(candidate);
    if (!isLocalFilePath(file) || !inside(file)) return null;
    const info = await stat(file);
    if (!info.isFile() || info.size <= 0) return null;
    approved.add(file);
  }
  return [...approved];
}

export async function deliverAgentJob(job, call, attachmentDirectory = process.env.LINE_AGENT_ATTACHMENT_DIR, diagnostic = {}) {
  if (!/^[0-9a-f-]{36}$/.test(job?.id) || !/^sender:[a-f0-9]{24}$/.test(job.account) ||
      !/^chat:[a-f0-9]{24}$/.test(job.chat) || !['direct','group'].includes(job.kind) ||
      typeof job.roomName !== 'string' || !job.roomName.trim() || typeof job.answer !== 'string' ||
      !job.answer.trim() || job.answer.length > 3500) return 'refused';
  const { text, files: requestedFiles } = parseAgentDelivery(job.answer);
  const files = await approvedAttachments(requestedFiles, attachmentDirectory).catch(() => null);
  if (!files || (!text && !files.length)) {
    diagnostic.code = !files ? 'LINE_ATTACHMENT_NOT_ALLOWED' : 'LINE_REPLY_EMPTY';
    diagnostic.provenUnsent = !files;
    return 'refused';
  }
  let recorded = false;
  try {
    if (text) {
      const result = await call('send_message_auto',{
        chatName: job.roomName, chatType: job.kind, message: text, idempotencyKey: 'agent-' + job.id,
        expectedChatRef: job.chat, expectedOwnSenderRef: job.account,
      });
      if (result?.status !== 'RECORDED_LOCAL' || result.localRecordVerified !== true) return 'unknown';
      recorded = true;
    }
    for (let index = 0; index < files.length; index++) {
      const fileResult = await call('send_file_auto',{
        chatName: job.roomName, chatType: job.kind, filePath: files[index],
        idempotencyKey: 'agent-' + job.id + '-file-' + index,
        expectedChatRef: job.chat, expectedOwnSenderRef: job.account,
      });
      if (fileResult?.status !== 'RECORDED_LOCAL' || fileResult.localRecordVerified !== true) return 'unknown';
      recorded = true;
    }
    return 'recorded';
  } catch (error) {
    diagnostic.code = error.code;
    if (recorded) return 'unknown';
    if (error.sendStatus === 'NOT_SENT') {
      diagnostic.provenUnsent = true;
      if (error.code === 'LINE_DRAFT_CONFLICT') return 'waiting-draft';
      if (['LINE_FOCUS_UNAVAILABLE','LINE_CATEGORY_UNAVAILABLE','LINE_SEARCH_NOT_UNIQUE',
        'LINE_CHAT_UNVERIFIED','LINE_COMPOSER_UNVERIFIED','MAIN_DATABASE_AMBIGUOUS'].includes(error.code)) return 'waiting-line';
      return 'refused';
    }
    return error.sendStatus === 'DRAFTED' ? 'refused' : 'unknown';
  }
}

async function manageAgentSender() {
  if (process.env.LINE_AGENT_ALLOW_SEND !== '1') throw new Error('LINE_AGENT_ALLOW_SEND is required for the sender');
  const post = desktopClient();
  for (;;) {
    try {
      const { job } = await post('/api/agent/outbox',{ action: 'claim' });
      if (job) {
        let status = 'unknown';
        const diagnostic = {};
        try { status = await withMcp(({ call }) => deliverAgentJob(job,call,undefined,diagnostic)); }
        catch { /* Without a receipt, never assume the send can be repeated. */ }
        await post('/api/agent/outbox',{ action:'receipt',id:job.id,token:job.token,status,...diagnostic });
        console.log('Agent send outcome:',status);
      }
    } catch {
      console.error('Agent sender or receipt temporarily unavailable');
    }
    await delay(3000);
  }
}

export async function runDesktopBridge() {
  if (process.argv[2] === '--agent-send') return manageAgentSender();
  if (process.argv[2] === '--older-names') return learnOlderNames(Number(process.argv[3] ?? 3), process.argv.includes('--cross-room'));
  if (process.argv[2] === '--backfill') return backfillRooms();
  if (process.argv[2] === '--manage') return manageRooms(process.argv[3]);
  if (process.argv.includes('--find-chats')) {
    const terms = process.argv.slice(3);
    if (!terms.length) throw new Error('Provide a chat name or search term');
    await withMcp(async ({ call }) => {
      const matches = new Map();
      for (const query of terms) {
        const result = await call('list_line_recent_chats', { days: 30, limit: 20, query });
        for (const chat of result.chats ?? []) {
          matches.set(chat.chatRef, { name: chat.chatName, type: chat.chatType, lastMessageAt: chat.lastMessageAt });
        }
      }
      console.log(JSON.stringify([...matches.values()], null, 2));
    });
    return;
  }

  const probeCache = process.argv.includes('--probe-cache');
  if (process.argv.includes('--probe') || probeCache) {
    await withMcp(async ({ info, rpc, call }) => {
      const { tools } = await rpc('tools/list', {});
      if (!tools.some(tool => tool.name === 'get_line_local_messages')) throw new Error('Local reader tool unavailable');
      console.log('MCP initialized:', info.serverInfo.name, '| tools:', tools.length);
      const result = await call('get_line_status', {});
      // Avoid printing device, account, or process identifiers.
      const safeStatus = Object.fromEntries(Object.entries(result).filter(([key, value]) =>
        /status|verified|running/i.test(key) && ['string', 'boolean'].includes(typeof value)));
      console.log('get_line_status:', JSON.stringify(safeStatus), '| completed');
      if (probeCache) {
        const metadata = await call('list_line_recent_chats', { days: 14, limit: 1 });
        if (!metadata.ok || !Array.isArray(metadata.chats)) throw new Error('Recent-chat metadata is unavailable');
        console.log('Local cache metadata available | sample count:', metadata.chats.length);
      }
    });
    return;
  }

  const [chatName, chatType] = process.argv.slice(2);
  if (!chatName || !['direct', 'group'].includes(chatType)) {
    throw new Error('Usage: node desktop-bridge.mjs "exact chat name" direct|group [--watch]');
  }
  const post = desktopClient();
  const watch = process.argv.includes('--watch');
  const resolveMedia = process.argv.includes('--resolve-media');
  const includeOwn = process.argv.includes('--include-own');
  const date = process.argv.find(arg => arg.startsWith('--date='))?.slice('--date='.length);
  const dateFrom = process.argv.find(arg => arg.startsWith('--date-from='))?.slice('--date-from='.length);
  const limitFlag = process.argv.find(arg => arg.startsWith('--limit='))?.slice('--limit='.length);
  const messageLimit = Number(limitFlag ?? 30);
  if (!Number.isInteger(messageLimit) || messageLimit < 1 || messageLimit > 30) {
    throw new Error('--limit must be between 1 and 30');
  }
  if ([date, dateFrom].some(value => value !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
    throw new Error('Use YYYY-MM-DD for --date and --date-from');
  }
  if (watch && resolveMedia) throw new Error('Use --resolve-media for a single scan');
  const chatRef = process.env.LINE_DESKTOP_CHAT_REF;
  const ownSenderRef = process.env.LINE_DESKTOP_ACCOUNT_REF;
  if ((chatRef && !ownSenderRef) || (!chatRef && ownSenderRef)) {
    throw new Error('If binding references, set both LINE_DESKTOP_CHAT_REF and LINE_DESKTOP_ACCOUNT_REF');
  }
  let binding = chatRef ? { expectedChatRef: chatRef, expectedOwnSenderRef: ownSenderRef } : {};

  do {
    try {
      const day = date ?? cacheDate.format();
      const result = await withMcp(({ call }) => call('get_line_local_messages', {
        chatName, chatType, dateFrom: dateFrom ?? day, dateTo: day, messageLimit,
        mediaMode: resolveMedia ? 'preview' : 'metadata', ...binding,
      }));
      if (!result.ok || !result.ownSenderRef || !result.chatRef) throw new Error('LINE Desktop identity unavailable');
      binding = { expectedChatRef: result.chatRef, expectedOwnSenderRef: result.ownSenderRef };
      const { received, accepted } = await publish(post, result, includeOwn, watch ? 'live' : 'history');
      console.log('Incoming records:', received, '| newly displayed:', accepted, '| more pages:', !!result.pagination?.hasMore);
    } catch (error) {
      if (!watch) throw error;
      console.error(error.message);
    }
    if (watch) await delay(30000);
  } while (watch);
}

