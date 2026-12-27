import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {readReviewInput} from '../src/experiments/operator-review.ts';
import {boardData,renderBoard} from '../scripts/defense-board.ts';

test('R236: a damaged source binary or protocol cannot produce a complete board',async()=>{
  for(const suffix of ['operator-index-v4.json','operator-index-v5.json','operator-index-v6.json','repair-study.json','completion-study.json','packet-study.json',
    'paired-routing-study.json','paired-routing.md','context-packet.ts',
    'market-development.json','market-confirmation.json','market-manifest.json','market-http.json',
    'market/generate.ts','market/robust.ts','market/judge.ts','market/methods.ts','market-http.ts']){
    await assert.rejects(boardData(async path=>{
      const bytes=await readReviewInput(path);
      return path.endsWith(suffix)?Buffer.concat([bytes,Buffer.from(' ')]):bytes;
    }),undefined,suffix);
  }
});

test('R237–239: display the exact paired comparison and expose regressions, never pool correlated conditions',async()=>{
  const board=await boardData();
  assert.deepEqual(board.modules.map(m=>m.owner),['Yan Zhuo','Yan Han','Zheng Sitian','Li Yiheng','Li Zhen']);
  assert.match(board.digest,/^[0-9a-f]{64}$/);
  const get=(n:number,id:string)=>{
    const p=board.modules[n-1]!.views.find(v=>v.id===id);
    assert.ok(p,id);
    return p;
  };
  for(const m of board.modules){
    assert.equal(new Set(m.views.map(v=>v.id)).size,m.views.length);
    for(const v of m.views){
      assert.ok(v.axis>0&&v.axis<v.columns.length&&v.rows.length>=2&&v.base!==v.pick);
      assert.ok(v.rows[v.base]&&v.rows[v.pick]&&v.source in board.sources);
      assert.ok(v.heading&&v.scope&&v.takeaway&&v.caveat&&v.condition&&v.method);
      for(const row of v.rows){
        assert.equal(row.length,v.columns.length);
        const value=parseFloat(String(row[v.axis]));
        assert.ok(Number.isFinite(value)&&value>=0);
        if(v.max!==undefined)assert.ok(value<=v.max);
      }
    }
  }
  const two=(n:number,key:string)=>{
    const v=get(n,key);
    return [v.base,v.pick].map(i=>Number.parseFloat(String(v.rows[i]![v.axis])));
  };
  assert.deepEqual(two(1,'recoverable'),[1476,1080]);
  for(const [key,n] of [['recoverable',188],['denied',94],['controls',24]] as const){
    const table=get(1,key);
    for(const row of table.rows){
      assert.equal(row.slice(1,5).reduce<number>((a,b)=>a+Number(b),0),n);
    }
  }
  assert.match(get(4,'combined').caveat,/13.*5 个.*9.*暂缓/);
  assert.match(get(1,'current').caveat,/没有加速/);
  assert.deepEqual(two(2,'budget-32'),[145,175]);
  assert.deepEqual(two(2,'packet-512'),[200,219]);
  assert.match(get(2,'packet-512').caveat,/字典/);
  assert.deepEqual(two(3,'routing-all'),[6.2447,4.3241]);
  assert.deepEqual(two(3,'paired-known'),[4481,4518]);
  assert.deepEqual(two(3,'paired-merged'),[4559,4544]);
  assert.deepEqual(two(4,'six'),[807,900]);
  assert.deepEqual(two(4,'combined'),[782,947]);
  for(const key of ['six','combined']){
    const v=get(4,key);
    assert.equal(v.details!.length,20);
    assert.ok(v.details!.every(r=>r[4]===Number(r[1])-Number(r[3])));
    for(const [col,index] of [[2,v.base],[3,v.pick]] as const)
      assert.equal(v.details!.reduce((n,r)=>n+Number(r[col]),0),v.rows[index]![1]);
  }
  assert.deepEqual(two(5,'budget-4'),[3831,3776]);
  assert.deepEqual(two(5,'days-all'),[1605,1467]);
  assert.deepEqual(two(5,'days-recentEdges'),[275,276]);
  assert.deepEqual(two(4,'market-timeline'),[911,956]);
  assert.deepEqual(two(4,'market-low'),[280,280]);
  assert.deepEqual(two(4,'market-high'),[328,357]);
  assert.deepEqual(two(4,'market-criteria'),[950,980]);
  assert.deepEqual(two(4,'market-stability'),[950,960]);
  assert.match(get(4,'market-stability').kind,/未启用/);
  assert.deepEqual(two(5,'market-2'),[759,782]);
  assert.deepEqual(two(5,'market-4'),[18505,17807]);
  for(const [module,condition] of [[4,'market-timeline'],[4,'market-stability'],[5,'market-2'],[5,'market-4']] as const){
    const view=get(module,condition);
    assert.equal(view.details!.length,13);
    for(const [col,index] of [[2,view.base],[3,view.pick]] as const)
      assert.equal(view.details!.reduce((n,r)=>n+Number(r[col]),0),view.rows[index]![1]);
  }
});

test('R240–243: deterministic single-file output contains nothing requiring an HTTP service',async()=>{
  const html=await renderBoard();
  assert.equal(html,await renderBoard());
  assert.ok(Buffer.byteLength(html)<230000);
  assert.doesNotMatch(html,/<script[^>]+src=|<link[^>]+href="https?:|localStorage|sessionStorage|fetch\s*\(|\bNaN\b/);
  assert.match(html,/Content-Security-Policy/);
  assert.match(html,/CC BY 4.0/);
  assert.match(html,/10.24432\/C5BW33/);
  assert.ok((await readFile('docs/evidence-review.md','utf8')).includes('512'));
});
