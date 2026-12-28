// Only project text and numeric costs are carried. The complete tokenizer
// stays in the development and reference environment.
const marker=' Evidence IDs:';
const exportedWords='obs row csv daily case op order report item price stock visitors units sold paid orders on hand promotion active supplement';
const invalid=()=>{throw Error('Invalid portable evidence table')};
const utf8=new TextEncoder();
export function byteCost(text){
  if(typeof text!=='string')throw Error('Expected evidence text');
  return utf8.encode(text).byteLength;
}
export function shortPieces(){
  const letters=Array.from('abcdef');
  const hex=letters.flatMap(a=>[a,...letters.flatMap(b=>[a+b,...letters.map(c=>a+b+c)])]);
  const stems=[...new Set([...hex,...exportedWords.split(' ')])];
  return ['',' ','-','_',':','.'].flatMap(prefix=>stems.map(x=>prefix+x));
}
export function splitIdentifier(text){
  if(typeof text!=='string'||!/^ [A-Za-z0-9_.:-]+(?:, [A-Za-z0-9_.:-]+)*$/.test(text))return;
  // The accepted grammar has only plain Latin runs, punctuation and ASCII digits.
  // Whitespace is exactly one space before each identifier, including the first.
  const chunks=text.match(/[^a-zA-Z0-9]?[a-zA-Z]+|[0-9]{1,3}| ?[^a-zA-Z0-9 ]+| /g);
  return chunks?.join('')===text?chunks:undefined;
}
export function counters(table){
  if(!table||table.version!=='commerce-count-1'||!Array.isArray(table.phrases)||
    table.phrases.length!==table.rows||table.rows<=0||table.rows>96||
    typeof table.costs!=='string'||!/^[1-9]+$/.test(table.costs))invalid();
  const index=new Map();
  for(const row of table.phrases){
    if(!Array.isArray(row)||row.length!==3)invalid();
    const [text,n,header]=row;
    if(typeof text!=='string'||!text||text.includes(marker)||index.has(text)||
      !Number.isSafeInteger(n)||n<1||n>byteCost(text)||!Number.isSafeInteger(header)||header<n||
      header>byteCost(text+marker))invalid();
    index.set(text,{n,header});
  }
  const stems=shortPieces();
  if(stems.length!==table.costs.length)invalid();
  const segments=new Map(stems.map((s,i)=>[s,Number(table.costs[i])]));
  function measure(text,letters){
    const cached=index.get(text);
    if(cached)return cached.n;
    const at=text.indexOf(marker);
    if(at<1)return byteCost(text);
    const head=index.get(text.slice(0,at));
    if(!head)return byteCost(text);
    const parts=splitIdentifier(text.slice(at+marker.length));
    if(!parts)return byteCost(text);
    let n=head.header;
    for(const part of parts){
      if(/^[0-9]+$/.test(part)){n++;continue}
      n+=letters?(segments.get(part)??part.length):part.length;
    }
    return n;
  }
  return {bytes:byteCost,sentence:text=>index.get(text)?.n??byteCost(text),
    numbers:text=>measure(text,false),compact:text=>measure(text,true)};
}
