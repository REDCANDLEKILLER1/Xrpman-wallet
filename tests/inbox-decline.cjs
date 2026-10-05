// Real UI methods with mocked confirmation, RPC and signers. No live signing or submissions.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),{test}=require('node:test');
const source=fs.readFileSync(process.argv[2]||path.join(__dirname,'..','index.html'),'utf8');
const ID='A'.repeat(64),NFT='B'.repeat(64),HASH='C'.repeat(64),flush=()=>new Promise(setImmediate);
const error=code=>Object.assign(new Error(code),{data:{error:code}});
function ctx(storage={}){
 const els={},calls=[],signed=[],messages=[],holds=new Set();let confirm;
 const el=id=>els[id]||(els[id]={innerHTML:'',style:{},classList:{toggle(){}},textContent:'',disabled:false});
 const c=vm.createContext({Map,Set,Promise,Date,Math,Number,JSON,Error,now:()=>Date.now(),setTimeout,clearTimeout,$:el,
  t:x=>x,I18N:{t:x=>x},short:x=>x,fmt:x=>String(x),curDisplay:x=>x,
  DBG:{info(){},warn(){}},toast:(m,k)=>messages.push([m,k]),
  lsGet:(k,d)=>storage[k]||d,lsSet:(k,v)=>storage[k]=JSON.parse(JSON.stringify(v)),
  Confirm:{show:(title,lines,cb)=>confirm={title,lines,cb}},Xaman:{newCid:()=> 'decline-cid',pending:()=>({}),status:async()=>null},
  Busy:{isBusy:k=>holds.has(k),run:async(k,_,__,work)=>{if(holds.has(k))return;holds.add(k);try{return await work();}finally{holds.delete(k);}}},
  Wallet:{addr:'recipient',walletType:'xaman',signAndSubmit:async(tx,opts)=>{signed.push({tx,opts});return c.signResult;}}
 });
 vm.runInContext(source.slice(source.indexOf('const txResultMsg ='),source.indexOf('// Tokens with at least'))+'\nglobalThis.txResultMsg=txResultMsg;',c);
 vm.runInContext(source.slice(source.indexOf('const Inbox = {'),source.indexOf('const Send = {'))+'\nglobalThis.Inbox=Inbox;',c);
 const a=source.indexOf('  _readDeadline(promise, r, ms) {'),b=source.indexOf('  req(r, opts = {}) {',a);
 c.XRPL=vm.runInContext('({'+source.slice(a,b)+'})',c);
 c.node={LedgerEntryType:'NFTokenOffer',Owner:'sender',Destination:'recipient',NFTokenID:NFT,Flags:1,Amount:'0'};
 c.txResult={hash:HASH,validated:true,Account:'recipient',TransactionType:'NFTokenCancelOffer',NFTokenOffers:[ID],meta:{TransactionResult:'tesSUCCESS'}};
 c.respond=q=>({result:q.command==='tx'?c.txResult:{index:ID,validated:true,node:c.node}});
 c.XRPL.req=async(q,opts)=>{calls.push({q,opts});return c.respond(q,opts);};
 c.signResult={signed:true,txid:HASH,account:'recipient'};
 c.Inbox._syncWallet();c.Inbox.items=[{kind:'nft',incoming:true,id:ID,nft:NFT,from:'sender',amount:'0'}];
 Object.assign(c,{el,calls,signed,messages,storage,confirm:()=>confirm});return c;
}
test('incoming verified NFT shows Accept and Decline; stale row has neither action',()=>{
 const c=ctx();c.Inbox.render();assert.match(c.el('inboxBody').innerHTML,/Inbox.declineNFT/);assert.match(c.el('inboxBody').innerHTML,/Inbox.acceptNFT/);
 c.Inbox.items[0].stale=true;c.Inbox.render();assert.doesNotMatch(c.el('inboxBody').innerHTML,/Inbox.declineNFT|Inbox.acceptNFT/);
});
test('Decline only opens a confirmation and identifies full signing wallet, offer and fee',async()=>{
 const c=ctx();await c.Inbox.declineNFT(ID);assert.equal(c.signed.length,0);assert.equal(c.confirm().title,'Decline NFT offer');
 const lines=JSON.stringify(c.confirm().lines);assert.match(lines,/recipient/);assert.match(lines,/network transaction fee/);assert.match(lines,/NFT stays with its current owner/);assert.ok(lines.includes(ID));
});
test('confirmed decline submits only the offer ID in NFTokenCancelOffer and waits for validation',async()=>{
 const c=ctx();await c.Inbox.declineNFT(ID);await c.confirm().cb();assert.equal(c.signed.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(c.signed[0].tx)),{TransactionType:'NFTokenCancelOffer',Account:'recipient',NFTokenOffers:[ID]});assert.equal(c.Inbox.items.length,0);assert.match(c.messages.at(-1)[0],/declined/);
});
test('watch-only and malformed offer IDs cannot request a signature',async()=>{
 const c=ctx();c.Wallet.walletType='watch';await c.Inbox.declineNFT(ID);assert.equal(c.confirm(),undefined);assert.equal(c.signed.length,0);
 c.Wallet.walletType='xaman';c.Inbox.items[0].id='bad';await c.Inbox.declineNFT('bad');assert.equal(c.calls.length,0);
});
test('another destination or mismatched NFT blocks the confirmation',async()=>{
 for(const change of [{Destination:'someone-else'},{NFTokenID:'wrong'},{Owner:'other'},{Flags:0}]){const c=ctx();Object.assign(c.node,change);await c.Inbox.declineNFT(ID);assert.equal(c.confirm(),undefined);assert.equal(c.signed.length,0);}
});
test('unavailable, unvalidated and malformed ledger reads never enable cancellation',async()=>{
 for(const respond of [()=>Promise.reject(error('tooBusy')),()=>({result:{validated:false,node:{}}}),()=>({result:{index:ID}})]){const c=ctx();c.respond=respond;await c.Inbox.declineNFT(ID);assert.equal(c.confirm(),undefined);assert.equal(c.Inbox.items.length,1);}
});
test('already absent offer disappears without a transaction',async()=>{
 const c=ctx();c.respond=()=>Promise.reject(error('entryNotFound'));await c.Inbox.declineNFT(ID);assert.equal(c.signed.length,0);assert.equal(c.Inbox.items.length,0);assert.match(c.messages.at(-1)[0],/already gone/);
});
test('wallet change after confirmation blocks signing',async()=>{
 const c=ctx();await c.Inbox.declineNFT(ID);c.Wallet.addr='different';await c.confirm().cb();assert.equal(c.signed.length,0);assert.match(c.messages.at(-1)[0],/Wallet changed/);
});
test('wallet change during final preflight blocks signing',async()=>{
 const c=ctx();await c.Inbox.declineNFT(ID);c.respond=()=>{c.Wallet.addr='different';return {result:{index:ID,node:c.node}};};await c.confirm().cb();assert.equal(c.signed.length,0);
});
test('offer removed between review and approval requires no signature',async()=>{
 const c=ctx();await c.Inbox.declineNFT(ID);c.respond=()=>Promise.reject(error('entryNotFound'));await c.confirm().cb();assert.equal(c.signed.length,0);assert.equal(c.Inbox.items.length,0);
});
test('duplicate confirmation callbacks produce one signature',async()=>{
 const c=ctx();let resolve;c.Wallet.signAndSubmit=async(tx,opts)=>{c.signed.push({tx,opts});return new Promise(r=>resolve=r);};await c.Inbox.declineNFT(ID);const first=c.confirm().cb();await flush();await c.confirm().cb();assert.equal(c.signed.length,1);resolve(c.signResult);await first;
});
test('signing alone is not reported as successful cancellation',async()=>{
 const c=ctx();c.txResult.validated=false;await c.Inbox.declineNFT(ID);await c.confirm().cb();assert.equal(c.Inbox.items.length,1);assert.match(c.messages.at(-1)[0],/awaiting ledger/);assert.ok(c.storage.inboxDeclinePending['recipient:'+ID]);
});
test('pending cancellation blocks a duplicate signature and recovers after validation',async()=>{
 const c=ctx();c.txResult.validated=false;await c.Inbox.declineNFT(ID);await c.confirm().cb();await c.Inbox.declineNFT(ID);assert.equal(c.signed.length,1);
 c.txResult.validated=true;await c.Inbox.declineNFT(ID);assert.equal(c.signed.length,1);assert.equal(c.Inbox.items.length,0);assert.equal(Object.keys(c.storage.inboxDeclinePending).length,0);
});
test('ledger failure clears the hold but leaves the offer available for review',async()=>{
 const c=ctx();c.txResult.meta.TransactionResult='tecNO_PERMISSION';await c.Inbox.declineNFT(ID);await c.confirm().cb();assert.equal(c.Inbox.items.length,1);assert.equal(Object.keys(c.storage.inboxDeclinePending).length,0);assert.match(c.messages.at(-1)[0],/creator or named recipient/);
});
test('wrong signed account or altered offer list cannot report success',async()=>{
 for(const change of [{Account:'wrong'},{NFTokenOffers:[NFT]},{TransactionType:'Payment'}]){const c=ctx();Object.assign(c.txResult,change);await c.Inbox.declineNFT(ID);await c.confirm().cb();assert.equal(c.Inbox.items.length,1);assert.match(c.messages.at(-1)[0],/does not match/);assert.ok(c.storage.inboxDeclinePending['recipient:'+ID]);}
});
test('wrong transaction hash stays pending',async()=>{
 const c=ctx();c.txResult.hash='D'.repeat(64);await c.Inbox.declineNFT(ID);await c.confirm().cb();assert.equal(c.Inbox.items.length,1);assert.match(c.messages.at(-1)[0],/awaiting ledger/);
});
test('explicit Xaman rejection allows a later reviewed retry',async()=>{
 const c=ctx();c.signResult={signed:false,rejected:true};await c.Inbox.declineNFT(ID);await c.confirm().cb();assert.equal(Object.keys(c.storage.inboxDeclinePending).length,0);assert.equal(c.Inbox.items.length,1);
});
test('session UUID checkpoint recovers after reload without signing twice',async()=>{
 const c=ctx();c.Wallet.signAndSubmit=async(tx,opts)=>{opts.onCreated({uuid:'payload-1'});return {signed:false};};await c.Inbox.declineNFT(ID);await c.confirm().cb();
 const reloaded=ctx(c.storage);reloaded.Xaman.status=async id=>{assert.equal(id,'payload-1');return {meta:{signed:true},response:{txid:HASH}};};await reloaded.Inbox.declineNFT(ID);assert.equal(reloaded.signed.length,0);assert.equal(reloaded.Inbox.items.length,0);
});
test('rejected saved signing session clears the durable hold',async()=>{
 const c=ctx();c.Inbox._saveDecline('recipient',ID,{uuid:'rejected'});c.Xaman.status=async()=>({meta:{signed:false,resolved:true}});await c.Inbox.declineNFT(ID);assert.equal(c.signed.length,0);assert.equal(Object.keys(c.storage.inboxDeclinePending).length,0);
});
test('local validated success removes offer; local pre-sign failure clears hold',async()=>{
 for(const ok of [true,false]){const c=ctx();c.Wallet.walletType='local';c.signResult=ok?{signed:true,verified:true,code:'tesSUCCESS',txid:HASH}:{signed:false,retrySafe:true};await c.Inbox.declineNFT(ID);await c.confirm().cb();assert.equal(c.Inbox.items.length,ok?0:1);assert.equal(Object.keys(c.storage.inboxDeclinePending).length,0);}
});
test('NFT permission errors explain account/ownership and distinguish immutable transfer restriction',()=>{
 const c=ctx();assert.match(c.txResultMsg('tecNO_PERMISSION',{TransactionType:'NFTokenAcceptOffer'}),/seller still owns/);assert.doesNotMatch(c.txResultMsg('tecNO_PERMISSION'),/issuer/);assert.match(c.txResultMsg('tefNFTOKEN_IS_NOT_TRANSFERABLE'),/minted with transfer restrictions/);
});
test('a wrong-wallet transaction proven failed releases the hold for corrected review',async()=>{
 const c=ctx();c.txResult.Account='wrong';c.txResult.meta.TransactionResult='tecNO_PERMISSION';await c.Inbox.declineNFT(ID);await c.confirm().cb();assert.equal(Object.keys(c.storage.inboxDeclinePending).length,0);assert.equal(c.Inbox.items.length,1);assert.match(c.messages.at(-1)[0],/different wallet/);
});
test('Xaman checkpoints the new session before displaying its signing overlay',async()=>{
 const c=ctx(),a=source.indexOf('  async signAndWait(txjson,'),b=source.indexOf('  async verifyLedger(',a);const methods=vm.runInContext('({'+source.slice(a,b)+'})',c);const order=[];
 const x={...methods,create:async()=>({uuid:'U',cid:'C'}),showOverlay:()=>{order.push('overlay');throw Error('STOP BEFORE SIGNING');}};
 await assert.rejects(x.signAndWait({TransactionType:'NFTokenCancelOffer'},{onCreated:p=>{assert.equal(p.uuid,'U');order.push('checkpoint');}}),/STOP BEFORE SIGNING/);assert.deepEqual(order,['checkpoint','overlay']);
});
test('confirmed cancellation invalidates an older Inbox scan so it cannot resurrect the offer',async()=>{
 const c=ctx();const run={addr:'recipient'};c.Inbox._run=run;c.Inbox._scanning=true;const old=c.Inbox.items.slice();c.Inbox._declineDone('recipient',ID);c.Inbox._publish(run,'history',old);assert.equal(c.Inbox.items.length,0);assert.equal(c.Inbox._scanning,false);
});
