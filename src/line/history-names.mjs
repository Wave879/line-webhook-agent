import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function normalizeHistory(text) {
  const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const iso = (day, month, year) => String(Number(year) >= 2500 ? Number(year) - 543 : Number(year)) +
    '-' + String(month).padStart(2, '0') + '-' + day.padStart(2, '0');
  return text.replace(/^\uFEFF/, '')
    .replace(/^(?:[ก-๙.]+,?[ \t]+)?(\d{1,2})[./-](\d{1,2})[./-]((?:20|25)\d{2})(?:[ \t]+[ก-๙.]+)?(?=\r?$)/gm,
      (_, day, month, year) => iso(day, month, year))
    .replace(/^(?:[ก-๙.]+,?[ \t]+)?(\d{1,2})[ \t]+([ก-๙.]+)[ \t]+((?:20|25)\d{2})(?=\r?$)/gm,
      (line, day, thaiMonth, year) => {
        const month = months.indexOf(thaiMonth) + 1;
        return month ? iso(day, month, year) : line;
      });
}

export async function parseExportedHistory(text) {
  const root = resolve(process.env.LINE_MCP_DIR ?? '.');
  const parser = await import(pathToFileURL(join(root, 'src/extensions/line-history.mjs')).href);
  return parser.parseLineHistory(normalizeHistory(text));
}

function signature(date, time, text) {
  return JSON.stringify([date, time, text.replace(/\r\n?/g, '\n').normalize('NFC')]);
}

function addIndexed(map, key, item) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(item);
}

export function matchHistoryNames(inbox, messages, { account, chat, timezone }) {
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  });
  const exported = new Map();
  for (const row of messages) {
    if (row.kind !== 'message' || !row.date || !row.time || !row.sender?.trim() || !row.text?.trim()) continue;
    addIndexed(exported, signature(row.date, row.time, row.text), row.sender.trim());
  }
  const local = new Map();
  for (const row of inbox) {
    if (row.origin !== 'line-desktop-mcp' || row.accountId !== account || row.chat.id !== chat ||
        row.type !== 'text' || !Number.isFinite(row.time) || !row.sender.id ||
        !row.content.text?.trim() || row.content.text.length >= 2000) continue;
    const [date, time] = clock.format(row.time).split(' ');
    addIndexed(local, signature(date, time, row.content.text), row);
  }
  const candidates = new Map();
  for (const [key, rows] of local) {
    const names = exported.get(key);
    if (rows.length !== 1 || names?.length !== 1) continue;
    const { sender } = rows[0];
    if (sender.own || sender.name || names[0].length > 80 || /[\u0000-\u001f\u007f]/.test(names[0])) continue;
    addIndexed(candidates, sender.id, names[0]);
  }
  return [...candidates].flatMap(([sender, names]) =>
    new Set(names).size === 1 ? [{ sender, name: names[0], matches: names.length }] : []);
}
