// Exact at the accepted decimal value. This cannot undo rounding that
// occurred when an upstream source converted its data to JSON numbers.
type Mean={amount:bigint;divisor:bigint};
function gcd(a:bigint,b:bigint){
  while(b)[a,b]=[b,a%b];
  return a;
}
function decimal(n:number):Mean{
  if(!Number.isFinite(n)||n<0)throw RangeError('Price must be finite and nonnegative');
  if(Number.isSafeInteger(n))return {amount:BigInt(n),divisor:1n};
  const [digits,exponent='0']=String(n).split('e');
  const [whole,part='']=digits!.split('.');
  const scale=part.length-Number(exponent);
  const amount=BigInt(whole!+part);
  return scale>=0?{amount,divisor:10n**BigInt(scale)}:{amount:amount*10n**BigInt(-scale),divisor:1n};
}
function mean(values:Iterable<Mean>):Mean|undefined{
  let amount=0n,divisor=1n,n=0n;
  for(const v of values){
    const factor=gcd(divisor,v.divisor);
    amount=amount*(v.divisor/factor)+v.amount*(divisor/factor);
    divisor*=v.divisor/factor;
    n++;
  }
  if(!n)return;
  divisor*=n;
  const factor=gcd(amount,divisor);
  return {amount:amount/factor,divisor:divisor/factor};
}

/** Average the available quotes per day before weighting every day equally. */
export function equalDayPrice(days:Iterable<readonly number[]>){
  const levels:Mean[]=[];
  for(const quotes of days){
    if(quotes.length===1)levels.push(decimal(quotes[0]!));
    else if(quotes.length)levels.push(mean(quotes.map(decimal))!);
  }
  return mean(levels);
}

/** Undefined = no comparison. Zero = below +3%. Scale strength linearly to +20%. */
export function priceRise(base:Mean|undefined,current:Mean|undefined){
  if(!base?.amount||!current)return;
  const anchor=base.amount*current.divisor;
  const increase=current.amount*base.divisor-anchor;
  if(increase*100n<anchor*3n)return 0;
  if(increase*5n>=anchor)return 1;
  const precision=1_000_000_000_000_000n;
  return Number((increase*5n*precision+anchor/2n)/anchor)/Number(precision);
}
