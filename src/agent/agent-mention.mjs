export const defaultCallName = 'Ai+m';

function tokens(record,text) {
  if(Array.isArray(record.mentionTokens)) return record.mentionTokens;
  const legacy=record.leadingMention;
  if(!legacy) return [];
  return [{...legacy,start:text.length-text.trimStart().length}];
}

export function hasLeadingMention(record) {
  const text=record.content?.text??'';
  const start=text.length-text.trimStart().length;
  return tokens(record,text).some(token=>token.start===start);
}

export function mentionPrompt(record,callName=defaultCallName) {
  const text=record.content?.text;
  if(typeof text!=='string'||!text.includes('@')) return null;
  const mentions=tokens(record,text);
  const ranges=mentions.filter(token=>token.account===record.accountId).map(token=>({start:token.start,end:token.start+token.label.length}));
  const name=callName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const pattern=new RegExp('(?<![A-Za-z0-9_@])@'+name+'(?=$|[\\s:：,!?;()\\]。！？]|\\.(?=$|\\s))','giu');
  for(const match of text.matchAll(pattern)) {
    const start=match.index,end=start+match[0].length;
    if(!mentions.some(token=>start<token.start+token.label.length&&end>token.start||start===token.start)) ranges.push({start,end});
  }
  if(!ranges.length) return null;
  let from=0;
  const parts=[];
  for(const {start,end} of ranges.sort((a,b)=>a.start-b.start)) {
    if(start>from) parts.push(text.slice(from,start));
    from=Math.max(from,end);
  }
  parts.push(text.slice(from));
  return parts.join(' ').replace(/^[\s:：,]+|[\s:：,]+$/gu,'');
}
