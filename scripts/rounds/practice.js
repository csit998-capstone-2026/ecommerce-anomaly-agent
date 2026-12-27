export function practiceRound(){
  // Synthetic training fixture only. Do not stamp a real upload with these times.
  const shop='栖木家居（合成）';
  const lines=['门店ID,商品SKU,日期,成交件数,支付订单数,访客数,可售库存,商品价格,促销标记'];
  function series(name,regular,price,sale){
    for(let i=0;i<14;i++){
      const day='2026-02-'+String(i+1).padStart(2,'0');
      const state=sale(i);
      if(state.skip)continue;
      const units=state.units??regular,orders=Math.round(units*.8);
      lines.push([shop,name,day,units,orders,state.visits??orders*16,state.stock??regular*8,
        state.missing?'':price,0].join(','));
    }
  }
  series('晨光杯-01',40,39,i=>i===5?{units:160}:{});
  series('保温壶-02',60,159,i=>i>=7?{units:46}:{});
  series('餐盘-03',80,52,i=>i>=12?{units:10}:{});
  series('随行杯-04',35,88,i=>i>=12?{units:0,stock:0,visits:448}:{});
  series('茶壶-05',40,188,i=>i>=7?{units:32,visits:512}:{});
  series('酱碟-06',25,17,i=>i>=7?{units:21,missing:i===9}:{});
  series('汤碗-07',20,33,i=>i>=7?{units:21}:{});
  series('量勺-08',30,26,i=>({skip:i===8}));
  const local=stamp=>{
    const t=new Date(stamp);
    return new Date(t.getTime()-t.getTimezoneOffset()*60000).toISOString().slice(0,16);
  };
  return {text:lines.join('\n')+'\n',source:{source:'栖木家居 · 合成练习',declared:'true',
    updated:local('2026-02-16T00:00:00Z'),fetched:local('2026-02-16T01:00:00Z'),partial:false}};
}
