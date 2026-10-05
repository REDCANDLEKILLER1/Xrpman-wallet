// Read-only regressions using the real Inbox and read-deadline code; never signs or submits.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),{test}=require('node:test');
const source=fs.readFileSync(process.argv[2]||path.join(__dirname,'..','index.html'),'utf8');
const flush=()=>new Promise(setImmediate),never=()=>new Promise(()=>{});
const err=code=>Object.assign(new Error(code),{data:{error:code}});
const obj=(rows=[],extra={})=>({result:{account_objects:rows,ledger_hash:'H',validated:true,...extra}});
const hist=(rows=[],extra={})=>({result:{transactions:rows,ledger_index_min:1,ledger_index_max:100,validated:true,...extra}});
const offer=(id='O',extra={})=>({LedgerEntryType:'NFTokenOffer',index:id,Owner:'A',Destination:'B',NFTokenID:'N'+id,Flags:1,Amount:'0',...extra});
const check=(id='C')=>({LedgerEntryType:'Check',index:id,Account:'B',Destination:'A',SendMax:'100'});
const gift=(id='I',extra={})=>({validated:true,tx:{TransactionType:'NFTokenCreateOffer',Account:'B',Destination:'A',NFTokenID:'N'+id,Amount:'0',Flags:1,...extra},meta:{TransactionResult:'tesSUCCESS',AffectedNodes:[{CreatedNode:{LedgerEntryType:'NFTokenOffer',LedgerIndex:id}}]}});
function ctx(){
 let time=1791239000000,seq=0;const timers=new Map(),els={},calls=[],logs=[];
 const el=id=>els[id]||(els[id]={innerHTML:'',textContent:'',style:{},classList:{toggle(){},remove(){}},disabled:false});
 const c=vm.createContext({Map,Set,Promise,Date,Math,Number,JSON,Error,now:()=>time,$:el,t:x=>x,I18N:{t:x=>x},short:x=>x,fmt:n=>String(n),curDisplay:x=>x,
  setTimeout:(fn,ms)=>{timers.set(++seq,{fn,at:time+ms});return seq;},clearTimeout:id=>timers.delete(id),
  DBG:{info:x=>logs.push(x),warn:x=>logs.push(x)},Wallet:{addr:'A',walletType:'watch',signAndSubmit(){throw Error('MUST NEVER SIGN');}},
  Confirm:{close(){},show(){throw Error('Unexpected signing dialog');}},toast(){},App:{go(){}},Xaman:{newCid(){}}});
 const start=source.indexOf('const Inbox = {'),end=source.indexOf('const Send = {',start);
 vm.runInContext(source.slice(start,end)+'\nglobalThis.Inbox=Inbox;',c);
 const a=source.indexOf('  _readDeadline(promise, r, ms) {'),b=source.indexOf('  req(r, opts = {}) {',a);
 c.XRPL=vm.runInContext('({'+source.slice(a,b)+'})',c);
 c.respond=q=>q.command==='account_tx'?hist():q.command==='ledger_entry'?Promise.reject(err('entryNotFound')):obj();
 c.XRPL.req=(q,opts={})=>{calls.push({q,opts});return c.XRPL._readDeadline(Promise.resolve().then(()=>c.respond(q,opts)),q,opts.timeoutMs);};
 c.el=el;c.calls=calls;c.logs=logs;c.timers=timers;
 c.tick=async ms=>{time+=ms;for(const [id,t]of [...timers])if(t.at<=time){timers.delete(id);t.fn();}await flush();};
 return c;
}
test('outgoing offers and checks paint while history is stalled',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?never():q.type==='check'?obj([check()]):obj([offer()]);
 const run=c.Inbox.scan();await flush();assert.match(c.el('inboxBody').innerHTML,/NO/);assert.equal(c.Inbox.items.length,2);assert.match(c.el('inboxBody').innerHTML,/Checking Inbox/);
 await c.tick(8000);await run;assert.match(c.el('inboxBody').innerHTML,/Could not finish/);assert.match(c.el('inboxBody').innerHTML,/NO/);assert.equal(c.Inbox._scanning,false);
});
test('opening during a background scan joins it, promotes reads and repaints when done',async()=>{
 const c=ctx();let resolve;const p=new Promise(r=>resolve=r);c.respond=q=>q.type==='nft_offer'?p:q.command==='account_tx'?hist():obj();
 const bg=c.Inbox.scanQuiet();await flush();const fg=c.Inbox.scan();await flush();assert.ok(c.calls.some(x=>x.q.type==='nft_offer'&&x.opts.foreground));
 resolve(obj([offer()]));await Promise.all([bg,fg]);assert.match(c.el('inboxBody').innerHTML,/NO/);assert.doesNotMatch(c.el('inboxBody').innerHTML,/spinner/);
});
test('all stalled reads stop with retry rather than a false empty Inbox',async()=>{
 const c=ctx();c.respond=never;const run=c.Inbox.scan();await flush();await c.tick(8000);await run;
 assert.match(c.el('inboxBody').innerHTML,/Refresh Inbox/);assert.doesNotMatch(c.el('inboxBody').innerHTML,/No offers found|spinner/);assert.match(c.el('inboxSummary').innerHTML,/incomplete/);
});
test('one slow incoming lookup does not block another verified offer',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist([gift('I1'),gift('I2')]):q.command==='ledger_entry'?(q.index==='I1'?never():{result:{index:q.index,node:offer(q.index,{Owner:'B',Destination:'A'})}}):obj();
 const run=c.Inbox.scan();await flush();assert.match(c.el('inboxBody').innerHTML,/NI2/);await c.tick(8000);await run;assert.match(c.el('inboxBody').innerHTML,/Could not finish/);assert.ok(c.Inbox.items.some(i=>i.id==='I2'));
});
test('overloaded verification retains the same-wallet last-known offer without actions',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist([gift()]):q.command==='ledger_entry'?{result:{index:'I',node:offer('I',{Owner:'B',Destination:'A'})}}:obj();
 await c.Inbox.scan();c.respond=q=>q.command==='account_tx'?hist([gift()]):q.command==='ledger_entry'?Promise.reject(err('tooBusy')):obj();await c.Inbox.scan();
 assert.equal(c.Inbox.items[0].stale,true);assert.match(c.el('inboxBody').innerHTML,/Last known/);assert.doesNotMatch(c.el('inboxBody').innerHTML,/Inbox.acceptNFT/);assert.equal(c.Inbox._find('I'),undefined);
});
test('only entryNotFound authoritatively removes a cached incoming offer',async()=>{
 const c=ctx();c.Inbox._syncWallet();c.Inbox.items=[{kind:'nft',id:'I',incoming:true}];c.respond=q=>q.command==='account_tx'?hist([gift()]):q.command==='ledger_entry'?Promise.reject(err('entryNotFound')):obj();
 await c.Inbox.scan();assert.equal(c.Inbox.items.length,0);assert.equal(c.Inbox._errors.length,0);
});
test('object pagination follows markers, pins the ledger and deduplicates',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist():q.type==='check'?obj():q.marker?obj([offer(),offer('O2')]):obj([offer()],{marker:'next'});
 await c.Inbox.scan();assert.equal(c.Inbox.items.length,2);assert.equal(c.calls.find(x=>x.q.marker).q.ledger_hash,'H');
});
test('checks beyond the first page load too',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist():q.type==='nft_offer'?obj():q.marker?obj([check('C2')]):obj([check()],{marker:'c2'});
 await c.Inbox.scan();assert.equal(c.Inbox.items.filter(i=>i.kind==='check').length,2);
});
test('a repeated marker produces a partial warning, preserving rows',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist():q.type==='check'?obj():obj([offer()],{marker:'repeat'});
 await c.Inbox.scan();assert.equal(c.calls.filter(x=>x.q.type==='nft_offer').length,2);assert.match(c.el('inboxBody').innerHTML,/Could not finish/);assert.equal(c.Inbox.items.length,1);
});
test('ledger mismatch on page two never silently completes',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist():q.type==='check'?obj():q.marker?obj([offer('BAD')],{ledger_hash:'OTHER'}):obj([offer()],{marker:'next'});
 await c.Inbox.scan();assert.equal(c.Inbox.items.length,1);assert.equal(c.Inbox._errors[0],'offers');
});
test('overload never triggers the unfiltered compatibility retry',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist():Promise.reject(err('tooBusy'));await c.Inbox.scan();
 assert.equal(c.calls.length,3);assert.equal(c.Inbox._errors.length,2);
});
test('invalid type filter falls back once and filters objects safely',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist():q.type==='check'?obj():q.type?Promise.reject(err('invalidParams')):obj([offer(),offer('OTHER',{Owner:'Z'}),check()]);
 await c.Inbox.scan();assert.equal(c.Inbox.items.length,1);assert.equal(c.Inbox.items[0].id,'O');
});
test('wallet switch clears prior rows and ignores late old-wallet replies',async()=>{
 const c=ctx();let resolve;c.respond=q=>q.account==='A'?new Promise(r=>resolve=r):q.command==='account_tx'?hist():obj([offer('B-O',{Owner:'B',Destination:'C'})]);
 const first=c.Inbox.scan();await flush();c.Wallet.addr='B';await c.Inbox.scan();resolve(obj([offer('OLD')]));await c.tick(8000);await first;
 assert.equal(c.Inbox._addr,'B');assert.ok(c.Inbox.items.every(i=>i.id!=='OLD'));assert.doesNotMatch(c.el('inboxBody').innerHTML,/NOLD/);
});
test('disconnect resets state and disables prior selection',async()=>{
 const c=ctx();c.Inbox._syncWallet();c.Inbox.items=[{kind:'nftout',id:'O'}];c.Inbox._sel={O:1};c.Wallet.addr=null;c.Inbox.refreshCard();c.Inbox.render();
 assert.equal(c.Inbox.items.length,0);assert.equal(c.Inbox.selIds().length,0);assert.equal(c.el('inboxCard').style.display,'none');assert.match(c.el('inboxBody').innerHTML,/Connect a wallet/);
});
test('failed refresh cannot select stale outgoing offers for batch cancel',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist():q.type==='check'?obj():obj([offer()]);await c.Inbox.scan();c.Inbox._sel={O:1};c.respond=()=>Promise.reject(err('tooBusy'));await c.Inbox.scan();
 assert.equal(c.Inbox.selIds().length,0);assert.equal(c.Inbox._pickable().length,0);
});
test('malformed and unvalidated responses cannot claim Inbox is empty',async()=>{
 for(const response of [{result:{}},obj([],{validated:false})]){const c=ctx();c.respond=()=>response;await c.Inbox.scan();assert.ok(c.Inbox._errors.length);assert.doesNotMatch(c.el('inboxBody').innerHTML,/No offers found/);}
});
test('unfunded accounts finish with a verified empty result',async()=>{
 const c=ctx();c.respond=()=>Promise.reject(err('actNotFound'));await c.Inbox.scan();assert.equal(c.Inbox._errors.length,0);assert.equal(c.Inbox.items.length,0);
});
test('older activity continues using the returned range and does not reread objects',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?(q.marker?hist([gift()]):hist([],{marker:{ledger:50,seq:1}})):q.command==='ledger_entry'?{result:{index:'I',node:offer('I',{Owner:'B',Destination:'A'})}}:obj();
 await c.Inbox.scan();assert.match(c.el('inboxBody').innerHTML,/Load older activity/);const count=c.calls.filter(x=>x.q.command==='account_objects').length;await c.Inbox.scan(true);
 assert.equal(c.calls.filter(x=>x.q.command==='account_objects').length,count);assert.equal(c.calls.find(x=>x.q.marker).q.ledger_index_max,100);assert.ok(c.Inbox.items.some(i=>i.id==='I'));
});
test('failed older-page verification keeps the cursor for retry',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?(q.marker?hist([gift()]):hist([],{marker:'next'})):q.command==='ledger_entry'?Promise.reject(err('tooBusy')):obj();
 await c.Inbox.scan();await c.Inbox.scan(true);assert.equal(c.Inbox._historyNext.marker,'next');assert.equal(c.Inbox._errors[0],'history');
});
test('live offer data supplies price and expired offers are excluded',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist([gift('I'),gift('X')]):q.command==='ledger_entry'?{result:{index:q.index,node:offer(q.index,{Owner:'B',Destination:'A',Amount:'5000000',...(q.index==='X'?{Expiration:1}:{})})}}:obj();
 await c.Inbox.scan();assert.equal(c.Inbox.items.length,1);assert.equal(c.Inbox.items[0].amount,'5000000');
});
test('index-only or mismatched ledger responses remain unverified',async()=>{
 for(const r of [{index:'I'},{index:'WRONG',node:offer('I',{Owner:'B',Destination:'A'})}]){const c=ctx();c.respond=q=>q.command==='account_tx'?hist([gift()]):q.command==='ledger_entry'?{result:r}:obj();await c.Inbox.scan();assert.equal(c.Inbox.items.length,0);assert.ok(c.Inbox._errors.length);}
});
test('a successful empty scan clears old rows and reports completion',async()=>{
 const c=ctx();c.Inbox._syncWallet();c.Inbox.items=[{kind:'nftout',id:'O'}];await c.Inbox.scan();assert.equal(c.Inbox.items.length,0);assert.ok(c.logs.some(x=>x.includes('Inbox scan ready')));assert.match(c.el('inboxBody').innerHTML,/No offers found/);
});
test('pagination shares a 15-second total budget rather than resetting per page',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist():q.type==='check'?obj():q.marker?never():new Promise(r=>c.setTimeout(()=>r(obj([offer()],{marker:'next'})),7500));
 const run=c.Inbox.scan();await flush();await c.tick(7500);assert.equal(c.calls.find(x=>x.q.marker).opts.timeoutMs,7500);await c.tick(7500);await run;
 assert.equal(c.Inbox._scanning,false);assert.equal(c.Inbox.items.length,1);assert.match(c.el('inboxBody').innerHTML,/Could not finish/);
});
test('late timed-out response cannot overwrite a successful retry',async()=>{
 const c=ctx();let resolve;c.respond=q=>q.command==='account_tx'?hist():q.type==='check'?obj():new Promise(r=>resolve=r);
 const first=c.Inbox.scan();await flush();await c.tick(8000);await first;c.respond=q=>q.command==='account_tx'?hist():q.type==='check'?obj():obj([offer('NEW')]);await c.Inbox.scan();resolve(obj([offer('OLD')]));await flush();
 assert.equal(c.Inbox.items[0].id,'NEW');assert.equal(c.Inbox.items.length,1);
});
test('loading older history retains warnings for failed object sections',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?(q.marker?hist():hist([],{marker:'next'})):Promise.reject(err('tooBusy'));
 await c.Inbox.scan();await c.Inbox.scan(true);assert.equal(c.Inbox._errors.length,2);assert.match(c.el('inboxBody').innerHTML,/Could not finish/);
});
test('NFTokenMint offers use the created offer and current node, not mint flags',async()=>{
 const c=ctx();c.respond=q=>q.command==='account_tx'?hist([gift('M',{TransactionType:'NFTokenMint',Flags:0})]):q.command==='ledger_entry'?{result:{index:'M',node:offer('M',{Owner:'B',Destination:'A'})}}:obj();
 await c.Inbox.scan();assert.equal(c.Inbox.items[0].id,'M');
});
test('conditional escrow data remains locked and uses the verified ledger entry',async()=>{
 const c=ctx();const tx={validated:true,tx:{TransactionType:'EscrowCreate',Account:'B',Destination:'A',Sequence:7},meta:{TransactionResult:'tesSUCCESS'}};
 c.respond=q=>q.command==='account_tx'?hist([tx]):q.command==='ledger_entry'?{result:{node:{LedgerEntryType:'Escrow',Account:'B',Destination:'A',Amount:'100',Condition:'AB',FinishAfter:9999999999}}}:obj();
 await c.Inbox.scan();assert.equal(c.Inbox.items[0].conditional,true);assert.equal(c.Inbox.items[0].ready,false);assert.match(c.el('inboxBody').innerHTML,/needs the sender/);
});
