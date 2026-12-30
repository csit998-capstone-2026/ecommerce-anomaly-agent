// M1 · Zheng Sitian — detection, grouping and onset. See docs/data-flow.md.
(function () {
  'use strict';
  const median = values => {
    const s = values.slice().sort((a,b) => a-b);
    return (s[Math.floor((s.length-1)/2)] + s[Math.floor(s.length/2)]) / 2;
  };
  const unique = values => [...new Set(values.filter(Boolean))];

  function detect({scope, products}) {
    const pools = new Map();
    for (const p of products) {
      const mid = median(p.ref.map(r => r.units));
      const noise = median(p.ref.map(r => Math.abs(r.units-mid)));
      const threshold = Math.max(.16, Math.min(.5, 2*noise/Math.max(1,mid)));
      const single = p.loss >= 5 && p.fall >= threshold;
      const offers = unique(p.live.map(r => r.offer));
      const warehouses = unique(p.live.map(r => r.warehouse));
      const type = offers.length === 1 ? 'offer' : warehouses.length === 1 ? 'warehouse' : 'solo';
      const label = type === 'offer' ? offers[0] : type === 'warehouse' ? warehouses[0] : p.id;
      const key = JSON.stringify([type,label]);
      if (!pools.has(key)) pools.set(key, {type,label,items:[]});
      pools.get(key).items.push({p,threshold,single,weak:p.fall >= .1 && p.loss >= 3});
    }

    return [...pools.values()].map(({type,label,items}) => {
      const count = items.filter(x => x.weak).length;
      const batch = type !== 'solo' && count >= 3 && count/items.length >= .6;
      const selected = items.filter(x => x.single || (batch && x.weak));
      const total = (key,i) => selected.reduce((sum,x) => sum + x.p[key][i].units, 0);
      const onset = scope.dates.find((_,i) => {
        const base = total('ref',i);
        return base > 0 && total('live',i) <= .8*base;
      }) || '';
      // Include unflagged SKUs so the store totals and the cohort denominator remain auditable.
      const members = items.map(({p,threshold,single,weak}) =>
        ({id:p.id,threshold,single,collective:batch && weak}));
      return {type,label,onset,members};
    });
  }

  globalThis.StoreM1 = Object.freeze({detect});
})();
