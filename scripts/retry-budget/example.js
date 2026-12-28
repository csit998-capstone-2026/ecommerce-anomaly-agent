const planner=makeRetryPlanner(planRead);
function retryExample(remaining,price,group,slot){
  const a={id:'A',cost:1,p:.9,group:'inventory'};
  const b={id:'B',cost:2,p:.95,group:a.group};
  const c={id:'C',cost:price,p:.8,group:group==='different'?'warehouse':group==='same'?a.group:undefined};
  const plan=planner.plan([b,c],remaining,a);
  const choice=planner.pick(plan,'balanced',slot);
  return {plan,choice,cost:choice==='B'?2:choice==='C'?price:0};
}
