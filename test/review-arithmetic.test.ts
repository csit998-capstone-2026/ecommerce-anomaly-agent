import {test} from 'node:test';
import assert from 'node:assert/strict';
import {descriptive} from '../scripts/reviews/schema.js';

test('R319: the two ratios pair the correct dates, repeated values count once, unknown and conflicting never become zero',()=>{
  const rows=[['01','units_sold',3],['01','units_sold',3],['01','paid_orders',2],['01','visitors',8],
    ['02','units_sold',0],['02','paid_orders',0],['02','visitors',2],
    ['03','units_sold',200],['03','units_sold',1],['03','paid_orders',2],['03','visitors',10],
    ['04','units_sold',4],['05','visitors',200],['06','units_sold',7,'stale'],['06','visitors',40,'error'],
    ['07','visitors',1000],['07','paid_orders',100],['07','units_sold',200]]
    .map(([day,metric,value,state])=>({date:'2026-03-'+day,metric,value,state:state??'ok'}));
  const period={start:'2026-03-01',end:'2026-03-06'};
  const m=descriptive(rows,period);
  assert.equal(m.days,6);
  assert.deepEqual(m.sales,{days:3,n:7,d:3});
  assert.deepEqual(m.ordersPerVisit,{days:3,n:4,d:20});
  assert.deepEqual(m.unitsPerOrder,{days:2,n:3,d:2});
  assert.deepEqual(descriptive(rows.toReversed(),period),m);
  assert.deepEqual(descriptive([],period).sales,{days:0,n:0,d:0});
  assert.deepEqual(descriptive(rows,{start:'2026-03-02',end:'2026-03-02'}).unitsPerOrder,{days:1,n:0,d:0});
});
