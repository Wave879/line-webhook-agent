import { normalizeSticker } from './stickers.mjs';

const lineMedia = new Set(['image', 'video', 'audio', 'file']);

export function linkedNames(message) {
  if (!/^sender:[0-9a-f]{24}$/.test(message?.senderRef) || !Array.isArray(message.mentions)) return [];
  return message.mentions.slice(0, 100).flatMap(entry => {
    const target = entry?.memberRef;
    if (!/^sender:[0-9a-f]{24}$/.test(target) || target === message.senderRef) return [];
    const profile = typeof entry.profile === 'string' ? entry.profile.trim() : '';
    const label = typeof entry.label === 'string' && entry.label.startsWith('@') ? entry.label.slice(1).trim() : '';
    const name = profile || label;
    if (!name || name.length > 80 || /[\p{Cc}\p{Cf}]/u.test(name) ||
        (!profile && (/^all$/i.test(name) || /[\/@]/.test(name) || !/\p{L}/u.test(name)))) return [];
    return [{ target, name, source: profile ? 'profile' : 'mention' }];
  });
}

function leadingMention(message) {
  if(typeof message.text!=='string'||!Array.isArray(message.mentions)) return null;
  const content=message.text.trimStart();
  const start=message.text.length-content.length;
  const candidates=message.mentions.slice(0,100).filter(entry=>{
    const label=entry?.label;
    if(typeof label!=='string'||label.length>81||!label.startsWith('@')||!content.startsWith(label)) return false;
    if(entry.startUtf16!==undefined||entry.endUtf16!==undefined) {
      return entry.startUtf16===start&&entry.endUtf16===start+label.length;
    }
    return !content[label.length]||/[\s:：,]/u.test(content[label.length]);
  });
  if(candidates.length!==1) return candidates.length?{account:null,label:''}:null;
  const entry=candidates[0];
  return {account:entry.memberRef??null,label:entry.label};
}

export function lineEvent(destination, event, origin) {
  const source = event.source ?? {};
  const message = event.message ?? {};
  const kind = { user: 'direct', group: 'group', room: 'room' }[source.type] ?? 'unknown';
  const type = event.type === 'message' ? message.type ?? 'unknown' : event.type;
  return {
    origin, accountId: destination ?? null,
    id: event.webhookEventId ?? message.id ?? null,
    time: event.timestamp ?? null, type,
    chat: { kind, id: source.groupId ?? source.roomId ?? (kind === 'direct' ? source.userId : null) ?? null, name: null },
    sender: { id: source.userId ?? null, name: null, own: false },
    content: {
      text: message.text ?? (type === 'flex' ? message.altText ?? null : null), messageId: message.id ?? null,
      fileName: message.fileName ?? null, sizeBytes: message.fileSize ?? null,
      durationMs: message.duration ?? null,
      sticker: type === 'sticker' ? normalizeSticker(message) : null,
      location: type === 'location' ? { latitude: message.latitude, longitude: message.longitude, address: message.address } : null,
      mediaState: lineMedia.has(type) ? (message.contentProvider?.type === 'external' ? 'external' : 'requires_download') : null,
    },
  };
}

export function desktopEvents(result) {
  if (!result?.chatRef || !result.ownSenderRef || !Array.isArray(result.messages)) {
    throw new Error('Incomplete LINE Desktop chat or account identity');
  }
  return result.messages.filter(message => result.includeOwn === true || message.senderRef !== result.ownSenderRef).map(message => {
    const media = message.media ?? {};
    const links = linkedNames(message);
    const firstMention=leadingMention(message);
    // The reader only establishes these numeric media types. Retain unknown codes.
    const type = {
      0: typeof message.text === 'string' ? 'text' : 'unknown', 1: 'image', 7: 'sticker',
      22: media.flex === true ? 'flex' : 'unknown',
    }[message.contentType]
      ?? (['image', 'video', 'audio', 'file'].includes(media.mediaType) ? media.mediaType
        : typeof media.fileName === 'string' && media.fileName.trim() ? 'file' : 'unknown');
    return {
      origin: 'line-desktop-mcp', id: message.sourceRef, time: message.sourceTimestamp, type,
      accountId: result.ownSenderRef,
      chat: { id: result.chatRef, kind: result.chatIdentity?.kind ?? 'unknown', name: result.chatName },
      sender: { id: message.senderRef ?? null, name: message.sender ?? null, own: message.senderRef === result.ownSenderRef },
      linkedNames: links,
      ...(links.some(link => link.target === result.ownSenderRef) ? { mentionedAccount: true } : {}),
      ...(firstMention?{leadingMention:firstMention}:{}),
      content: {
        text: message.text ?? null, messageId: message.sourceMessageId ?? null,
        rawType: message.contentType ?? null, fileName: media.fileName ?? null,
        sizeBytes: media.declaredFileBytes ?? null, sticker: normalizeSticker(media.sticker),
        mediaState: type === 'flex' ? null : media.state ?? null,
      },
    };
  });
}
