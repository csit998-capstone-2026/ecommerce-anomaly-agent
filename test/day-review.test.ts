import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dayFigures} from '../web/business-view.js';

const date='2026-02-15';
test('R207: a single day only, conservative labels for states, actual zeros and partial records',()=>{
  const series=[{date,units_sold:0,visitors:25,stock_on_hand:35,price:3.095,promotion_active:0,
    metricStates:{units_sold:'ok',visitors:'partial',stock_on_hand:'conflict',price:'ok',promotion_active:'ok'}}];
  const text=dayFigures(series,date,true);
  assert.match(text,/销量 0 件/);
  assert.match(text,/访客 25 人.*部分/);
  assert.match(text,/库存.*冲突/);
  assert.doesNotMatch(text,/35/);
  assert.match(text,/3\.095 元/);
  assert.match(text,/未促销/);
  assert.doesNotMatch(dayFigures(series,date,false),/价格|促销/);
  assert.equal(dayFigures(series,'2026-02-14',false),'');
  assert.equal(dayFigures(series,date+' 至 2026-02-20',true),'');
  assert.equal(dayFigures([...series,...series],date,false),'');
});
test('R207: no raw value for stale, missing or unread metrics',()=>{
  const series=[{date,units_sold:47,visitors:0,stock_on_hand:0,metricStates:{units_sold:'stale',visitors:'missing'}}];
  const text=dayFigures(series,date,false);
  assert.match(text,/销量.*过期/);
  assert.match(text,/访客.*缺失/);
  assert.doesNotMatch(text,/47|0|库存/);
});
