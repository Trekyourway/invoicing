// The browser may sign in and then read. Anything else is aborted before it leaves
// the machine, so a page script or a bug here cannot submit an action.
const LOGIN='login',LANDING='landing',READ='read';
export const PHASES={LOGIN,LANDING,READ};
const accountsPath='/Titan/gatewayAPI/userAccountsData';
const transactionsPath=/^\/Titan\/gatewayAPI\/lastTransactions\/[\w-]{1,40}\/Date$/;

// Called for every page load after the credentials were sent, before the new page can
// run a script. The phase can only become stricter.
export function phaseAfterNavigation(phase,url,origin){
  let u;
  try{u=new URL(url);}catch{return phase;}
  if(phase===READ||u.origin!==origin)return phase;
  if(/^\/apollo\/retail\d*\//.test(u.pathname))return READ;
  return u.pathname.startsWith('/apollo/')?LANDING:phase;
}
export function isAllowedRequest({url,method,phase,origin}){
  let u;
  try{u=new URL(url);}catch{return false;}
  if(phase===READ){
    return u.origin===origin&&method==='GET'&&(u.pathname===accountsPath||transactionsPath.test(u.pathname));
  }
  // An intermediate page after the credentials were sent may load, but not submit.
  if(phase===LANDING)return u.origin===origin&&['GET','HEAD'].includes(method);
  if(phase!==LOGIN)return false;
  if(u.protocol==='data:'||u.protocol==='blob:')return method==='GET';
  // Credentials may only be posted to the bank's own origin. No third-party scripts
  // or trackers run on the page while the password is present.
  return u.origin===origin&&['GET','POST','OPTIONS','HEAD'].includes(method);
}
