// Only loaded in the optional local follow-up service.
function destination(id,label,host){
  const a=document.createElement('a');
  a.id=id;
  a.target='_blank';
  a.rel='noopener';
  a.href='/followup';
  a.textContent=label;
  a.title=label+'（在新标签页打开）';
  host.append(a);
  return a;
}

document.documentElement.classList.add('local-desk');
destination('followup-link','跟进台账',document.querySelector('.side-nav'));
const link=destination('followup-register','登记跟进',document.querySelector('.report-shortcuts'));
const report=document.querySelector('#result-download');
function update(){
  const href=report.getAttribute('href');
  const url=href&&URL.canParse(href,location.href)?new URL(href,location.href):null;
  const path=url&&url.origin===location.origin&&!url.search&&!url.hash&&!url.username&&!url.password?url.pathname:'';
  const id=/^\/api\/runs\/(run-[a-f0-9-]{36})\/report$/.exec(path)?.[1];
  link.hidden=!id;
  if(id)link.setAttribute('href','/followup#run/'+id);
  else link.removeAttribute('href');
}
new MutationObserver(update).observe(report,{attributes:true,attributeFilter:['href']});
update();
