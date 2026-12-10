export const defaultCallName = 'Ai+m';

export function mentionPrompt(record,callName=defaultCallName) {
  const text=record.content?.text?.trimStart();
  if(!text?.startsWith('@')) return null;
  const mention=record.leadingMention;
  if(mention) {
    if(mention.account!==record.accountId) return null;
    return text.slice(mention.label.length).replace(/^[\s:：,]+/u,'').trim();
  }
  const name=callName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=new RegExp('^@'+name+'(?=$|[\\s:：,])','iu').exec(text);
  return match?text.slice(match[0].length).replace(/^[\s:：,]+/u,'').trim():null;
}
