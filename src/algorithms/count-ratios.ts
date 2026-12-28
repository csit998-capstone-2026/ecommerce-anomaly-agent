/** Exact, nonnegative quantities for count-derived comparisons. Never serialize these as report fields. */
export type Quantity=Readonly<{n:bigint;d:bigint}>;
function integer(value:number|bigint){
  if(typeof value==='number'&&!Number.isSafeInteger(value))throw RangeError('Expected an exact integer');
  return BigInt(value);
}
export function quantity(n:number|bigint,d:number|bigint=1n):Quantity{
  const numerator=integer(n),divisor=integer(d);
  if(numerator<0n||divisor<=0n)throw RangeError('Invalid nonnegative ratio');
  if(divisor===1n)return {n:numerator,d:1n};
  let a=numerator,b=divisor;
  while(b){const r=a%b;a=b;b=r;}
  return {n:numerator/a,d:divisor/a};
}
export function add(a:Quantity,b:Quantity):Quantity{
  if(a.d===1n&&b.d===1n)return {n:a.n+b.n,d:1n};
  return quantity(a.n*b.d+b.n*a.d,a.d*b.d);
}
export function divide(a:Quantity,b:Quantity){
  return quantity(a.n*b.d,a.d*b.n);
}
export function average(values:Iterable<Quantity>){
  let sum=quantity(0),days=0n;
  for(const value of values){
    sum=add(sum,value);
    days++;
  }
  if(days)return quantity(sum.n,sum.d*days);
}
export function reading(values:readonly number[]){
  if(values.length===1)return quantity(values[0]!);
  let total=0n;
  for(const v of values)total+=integer(v);
  return quantity(total,values.length);
}

/** Compare current with percent/100 of the reference. The caller owns strict vs inclusive policy. */
export function comparePercent(current:Quantity,reference:Quantity,percent:number): -1|0|1{
  const lhs=100n*current.n*reference.d;
  const rhs=integer(percent)*reference.n*current.d;
  return lhs===rhs?0:lhs<rhs?-1:1;
}
export function printed(q:Quantity){
  const n=Number(q.n),d=Number(q.d);
  if(Number.isFinite(n)&&Number.isFinite(d))return n/d;
  // Diverse source counts can produce large coprime divisors even for a small mean.
  // Rescale both operands for display only. Tests and thresholds use the integers.
  const scale=Math.max(q.n.toString(2).length,q.d.toString(2).length)-1010;
  return Number(q.n>>BigInt(scale))/Number(q.d>>BigInt(scale));
}
