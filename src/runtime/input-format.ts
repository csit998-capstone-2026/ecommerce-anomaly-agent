// Reject duplicate names before reading structured evidence or model output.
export class DuplicateField extends Error{
  constructor(){super('JSON 的同一对象中有重复字段。请核对原始文件。')}
}
export function parseUniqueJson(source=''){
  const text=source.charCodeAt(0)===0xfeff?source.slice(1):source;
  let decoded;
  try{decoded=JSON.parse(text)}catch{throw Error('JSON 格式无效，请检查文件内容。')}
  // Native parsing first validates the grammar. A second pass retains keys
  // before duplicate names would be lost. Decode escaped keys exactly once.
  const stack=[];
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='{'||ch==='['){
      if(stack.length>=33)throw Error('JSON 嵌套层数过多，请检查数据格式。');
      stack.push(ch==='{'?new Set():null);
    }else if(ch==='}'||ch===']')stack.pop();
    else if(ch==='"'){
      const first=i++;
      let escaped=false;
      while(text[i]!=='"'){
        if(text[i]==='\\'){escaped=true;i++}
        i++;
      }
      const seen=stack.at(-1);
      if(!seen)continue;
      let after=i+1;
      while(after<text.length&&text.charCodeAt(after)<=32)after++;
      if(text[after]!==':')continue;
      const key=escaped?JSON.parse(text.slice(first,i+1)):text.slice(first+1,i);
      if(seen.has(key))throw new DuplicateField();
      seen.add(key);
    }
  }
  return decoded;
}
