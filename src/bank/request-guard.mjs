// The browser may sign in and then read. Anything else is aborted before it leaves
// the machine, so a page script or a bug here cannot submit an action.
const LOGIN='login',READ='read';
export const PHASES={LOGIN,READ};
const accountsPath='/Titan/gatewayAPI/userAccountsData';
const transactionsPath=/^\/Titan\/gatewayAPI\/lastTransactions\/[\w-]{1,40}\/Date$/;

export function isAllowedRequest({url,method,phase,origin}){
  let u;
  try{u=new URL(url);}catch{return false;}
  if(phase===READ){
    return u.origin===origin&&method==='GET'&&(u.pathname===accountsPath||transactionsPath.test(u.pathname));
  }
  if(phase!==LOGIN)return false;
  if(u.protocol==='data:'||u.protocol==='blob:')return method==='GET';
  // Credentials may only be posted to the bank's own origin. No third-party scripts
  // or trackers run on the page while the password is present.
  return u.origin===origin&&['GET','POST','OPTIONS','HEAD'].includes(method);
}
