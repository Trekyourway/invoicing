// A tiny stand-in for the bank site. Invented data only.
import http from 'node:http';
export async function startFakeBank({outcome='ok',operations=[],future=[]}={}){
  const hits=[];
  const home='/apollo/retail2/#/MY_ACCOUNT_HOMEPAGE';
  const target={ok:home,renew:'/apollo/core/templates/lobby/masterPage.html#/PWD_RENEW',rejected:'/apollo/core/templates/lobby/masterPage.html#/LOGIN_PAGE',otp:'/login/#/OTP'}[outcome];
  const server=http.createServer((q,s)=>{
    const u=new URL(q.url,'http://x');let body='';
    q.on('data',d=>body+=d).on('end',()=>{
      hits.push({method:q.method,path:u.pathname,query:u.search,body});
      const signed=/s=1/.test(q.headers.cookie||'');
      const html=t=>{s.setHeader('content-type','text/html; charset=utf-8');s.end(t);};
      const json=o=>{s.setHeader('content-type','application/json');s.end(JSON.stringify(o));};
      if(u.pathname==='/login/')return html(`<input id=tzId><input id=tzPassword type=password><input id=aidnum><button class=sendBtn>go</button><script>
        document.querySelector('.sendBtn').onclick=async()=>{await fetch('/signin',{method:'POST',body:JSON.stringify([tzId.value,tzPassword.value,aidnum.value])});location.href=${JSON.stringify(target)};}</script>`);
      if(u.pathname==='/signin'){s.setHeader('set-cookie','s=1; HttpOnly');return json({});}
      // The signed-in page itself tries to send an action, as a hostile script would.
      if(u.pathname.startsWith('/apollo/retail'))return html(`home<script>const act=()=>fetch('/transfer',{method:'POST'}).catch(()=>{});act();setInterval(act,20)</script>`);
      if(u.pathname.startsWith('/apollo/'))return html(`lobby<script>fetch('/transfer',{method:'POST'}).catch(()=>{})</script>`);
      if(!signed){s.statusCode=401;return s.end();}
      if(u.pathname==='/Titan/gatewayAPI/userAccountsData')return json({UserAccountsData:{UserAccounts:[{NewAccountInfo:{AccountID:'0099887766'}}]}});
      if(u.pathname.startsWith('/Titan/gatewayAPI/lastTransactions/'))return json({CurrentAccountLastTransactions:{CurrentAccountInfo:{AccountBalance:123456},OperationEntry:operations,FutureTransactionsBlock:{FutureTransactionEntry:future}}});
      s.statusCode=404;s.end();
    });
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  return {origin:`http://127.0.0.1:${server.address().port}`,hits,stop:()=>new Promise(r=>{server.closeAllConnections();server.close(r);})};
}
export const op=(date,amount,ref,text)=>({OperationDate:date,ValueDate:date,OperationAmount:amount,OperationNumber:ref,OperationDescriptionToDisplay:text});
