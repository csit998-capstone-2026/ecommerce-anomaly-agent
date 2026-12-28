// Restore one packaged practice case on demand. This format is never an
// input option for user uploads, saved reports or service requests.
export function readExample({header,keys,values,rows}){
  const invalid=()=>Error('内置示例不完整，请重新下载工作台。');
  if(header.synthetic!==true||header.observations!==null||!rows.length||
    keys.some(list=>!list.length||new Set(list).size!==list.length||
      list.some(name=>typeof name!=='string'||!name)))throw invalid();
  const at=(list,id)=>{
    if(!Number.isSafeInteger(id)||id<0||id>=list.length)throw invalid();
    return list[id];
  };
  const observations=rows.map(([index,...ids])=>{
    const columns=at(keys,index);
    if(ids.length!==columns.length)throw invalid();
    return Object.fromEntries(columns.map((key,n)=>[key,at(values,ids[n])]));
  });
  return JSON.stringify({...header,observations});
}
