import { readFileSync } from 'node:fs';

const catalog = JSON.parse(readFileSync(new URL('../../assets/line-sticker-catalog.json', import.meta.url), 'utf8'));
const legacyReferences = new Map([
  ['1/406', 'https://static.worksmobile.net/static/wm/media/message-bot-api/line_works_sticker_list_new.pdf#page=3'],
]);

function stickerId(value) {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

export function normalizeSticker(sticker) {
  if (!sticker) return null;
  const packageId = stickerId(sticker.packageId);
  const id = stickerId(sticker.stickerId);
  const resourceType = typeof sticker.stickerResourceType === 'string' ? sticker.stickerResourceType : null;
  return packageId || id ? { packageId, stickerId: id, ...(resourceType ? { resourceType } : {}) } : null;
}

export function storeStickerPreview(html, pack, id) {
  const blocks = [...html.matchAll(/data-preview='([^']+)'/g)].flatMap(([, encoded]) => {
    try {
      return [JSON.parse(encoded.replaceAll('&quot;', '"').replaceAll('&amp;', '&'))];
    } catch {
      return [];
    }
  });
  if (!blocks.some(item => String(item?.id) === pack &&
      item.staticUrl?.startsWith('https://stickershop.line-scdn.net/stickershop/v1/product/' + pack + '/'))) return null;
  for (const item of blocks) {
    if (String(item?.id) !== id) continue;
    for (const candidate of [item.staticUrl, item.fallbackStaticUrl]) {
      if (typeof candidate !== 'string') continue;
      const url = URL.parse(candidate);
      if (url?.origin === 'https://stickershop.line-scdn.net' &&
          url.pathname.startsWith('/stickershop/v1/sticker/' + id + '/') &&
          /\/sticker[^/]*\.png$/i.test(url.pathname)) return url.href;
    }
  }
  return null;
}

export async function verifySticker(packageId, id, fetchPage = fetch) {
  const sticker = normalizeSticker({ packageId, stickerId: id });
  if (!sticker?.packageId || !sticker.stickerId) return null;
  packageId = sticker.packageId;
  id = sticker.stickerId;
  const storeUrl = 'https://store.line.me/stickershop/product/' + packageId + '/en';
  const imageUrl = 'https://stickershop.line-scdn.net/stickershop/v1/sticker/' + id + '/android/sticker.png';
  if (catalog.packages[packageId]?.includes(id)) {
    return { status: 'messaging-api', source: catalog.source + '#sticker-definitions', storeUrl, imageUrl };
  }
  const legacy = legacyReferences.get(packageId + '/' + id);
  if (legacy) return { status: 'line-works-reference', source: legacy, storeUrl, imageUrl };
  try {
    const response = await fetchPage(storeUrl, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (response.ok) {
      const imageUrl = storeStickerPreview(await response.text(), packageId, id);
      if (imageUrl) return { status: 'line-store', source: storeUrl, storeUrl, imageUrl };
    }
    return { status: 'unverified', source: catalog.source, storeUrl };
  } catch {
    return { status: 'store-unavailable', source: catalog.source, storeUrl };
  }
}
