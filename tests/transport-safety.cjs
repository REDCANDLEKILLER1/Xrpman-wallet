// Offline regression suite. Uses the real inline application methods with fake RPC/signers only.
// Run: node tests/transport-safety.cjs [path/to/index.html]
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
function ctx(storage = {}) {
  let clock = Date.now();
  const logs = [], messages = [];
  const c = vm.createContext({ CONFIG: { rpcNodes: ['wss://mock-a', 'wss://mock-b'] }, now: () => clock,
    setTimeout: fn => { clock += 4000; queueMicrotask(fn); return 1; }, clearTimeout() {},
    DBG: Object.fromEntries(['info','warn','error'].map(k => [k, (...a) => logs.push([k,...a])])),
    Lock: { locked:false }, toast: (...a) => messages.push(a), I18N: { t:x=>x }, t:x=>x, short:x=>x, txResultMsg:x=>x,
    _dexVolIsTrade:()=>false, _dexVolReport() {}, _dexVolWithMemo:x=>x,
    Wallet: { addr:'rMock', walletType:'local', refresh() {} }, App: { refreshHeaderPrice() {} },
    Xaman: { newCid:()=> 'mock' }, Skyfall: {}, Tickets: {scan() {}}, document: { querySelector:()=>null },
    $:()=>null, xrpl:{}, Inbox:{scanQuiet() {}},
    lsGet:(k,d)=>storage[k] === undefined ? d : JSON.parse(JSON.stringify(storage[k])),
    lsSet:(k,v)=>{storage[k]=JSON.parse(JSON.stringify(v));}
  });
  vm.runInContext(source.slice(source.indexOf('const XRPL = {'),source.indexOf('// xrpl.to API key'))+'\nglobalThis.XRPL=XRPL;globalThis.TXPL=TXPL;',c);
  vm.runInContext(source.slice(source.indexOf('const LocalAdapter = {'),source.indexOf('const WalletAdapters ='))+'\nglobalThis.LocalAdapter=LocalAdapter;',c);
  c.LocalAdapter.wallet={sign:()=>({hash:'MOCK_HASH',tx_blob:'MOCK_BLOB'})};c.LocalAdapter.addr='rMock';
  c.logs=logs;c.messages=messages;c.storage=storage;return c;
}
function methods(c,start,end) { const a=source.indexOf(start);assert(a>=0,start);const b=source.indexOf(end,a);assert(b>a,end);return vm.runInContext('({'+source.slice(a,b)+'})',c); }
function nft(c) {
  const n=methods(c, source.includes('  _pendingWrites()') ? '  _pendingWrites()' : '  async _runSel(kind, ids, to) {', '  transfer(id) {');
  Object.assign(n,{_mkSelTx:()=>({TransactionType:'NFTokenCreateOffer'}),_paintSel(){},_dropLocal(){},renderGrid(){},rescan(){}});return n;
}
function client(signError=false) {return { request:async q=>q.command==='account_info'?{result:{account_data:{Sequence:10},ledger_current_index:100}}:q.command==='fee'?{result:{drops:{base_fee:'10'}}}:{result:{validated:true,ledger_index:99}},autofill:async tx=>({...tx,Sequence:10,LastLedgerSequence:120}), submitAndWait:async()=>({result:{hash:'MOCK_HASH',meta:{TransactionResult:'tesSUCCESS'}}})};}
const proof={firstLedger:90,account:'rMock',sequence:10,lastLedgerSequence:100};
function notFound(searchedAll) { const e=new Error('Transaction not found');e.data={error:'txnNotFound'};if(searchedAll!==undefined)e.data.searched_all=searchedAll;return e; }

test('all eight inline scripts compile',()=>{let n=0;for(const m of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){if(/\bsrc\s*=/.test(m[1]))continue;new vm.Script(m[2]);n++;}assert.equal(n,8);});
test('READ single-flight, max concurrency 3, and TX-critical deferral',async()=>{
 const c=ctx();c.setTimeout=setTimeout;c.clearTimeout=clearTimeout;let active=0,max=0,calls=0;const wait=[];
 c.XRPL.get=async()=>({request:()=>new Promise(resolve=>{calls++;active++;max=Math.max(max,active);wait.push(()=>{active--;resolve({result:{}});});})});
 const p=c.XRPL.req({command:'account_info',account:'one'});assert.equal(p,c.XRPL.req({account:'one',command:'account_info'}));
 const ps=[p,...[2,3,4,5].map(i=>c.XRPL.req({command:'account_info',account:String(i)}))];await new Promise(setImmediate);assert.equal(calls,3);
 while(wait.length||c.XRPL._queue.length){wait.splice(0).forEach(fn=>fn());await new Promise(setImmediate);}await Promise.all(ps);assert.equal(max,3);assert.equal(calls,5);
 c.XRPL.enterTxCritical('test');const q=c.XRPL.req({command:'amm_info',account:'deferred'});await new Promise(setImmediate);assert.equal(wait.length,0);c.XRPL.exitTxCritical('test');await new Promise(setImmediate);wait.splice(0).forEach(fn=>fn());await q;
});
test('pre-sign reconnect retries once, signs and submits only once',async()=>{
 const c=ctx();let attempts=0,signs=0,submits=0,rotates=0;
 c.LocalAdapter.wallet.sign=()=>{signs++;return {hash:'MOCK_HASH',tx_blob:'MOCK_BLOB'};};
 c.TXPL.exclusive=async(_,fn)=>{attempts++;const cl=client();cl.autofill=async tx=>{if(attempts===1){const e=new Error("Couldn't connect to rippled.");e.data={error:'internal'};throw e;}return {...tx,Sequence:10,LastLedgerSequence:120};};cl.submitAndWait=async()=>{submits++;return {result:{meta:{TransactionResult:'tesSUCCESS'}}};};return fn(cl);};
 c.TXPL.invalidate=()=>rotates++;const r=await c.LocalAdapter.signAndSubmit({TransactionType:'OfferCreate'},{noVerify:true});assert.equal(r.signed,true);assert.deepEqual([attempts,signs,submits,rotates],[2,1,1,1]);
});
test('signed transport failure does not rebuild or resubmit',async()=>{
 const c=ctx();let signs=0,submits=0;c.LocalAdapter.wallet.sign=()=>{signs++;return {hash:'MOCK_HASH',tx_blob:'MOCK_BLOB'};};
 c.TXPL.exclusive=async(_,fn)=>{const cl=client();cl.submitAndWait=async()=>{submits++;throw new Error('connection lost');};return fn(cl);};c.TXPL.resolveHash=async()=>({state:'unresolved'});
 const r=await c.LocalAdapter.signAndSubmit({TransactionType:'OfferCreate'},{noVerify:true});assert.equal(r.unresolved,true);assert.equal(r.retrySafe,false);assert.deepEqual([signs,submits],[1,1]);assert.equal(r.proof.firstLedger,99);
});
for (const [label,err] of [['transport',new Error('network disconnected')],['missing history',notFound(false)],['unspecified history',notFound()]]) {
 test(`${label} must not turn into expiry`,async()=>{const c=ctx();c.TXPL.request=async()=>{throw err;};c.TXPL.validatedLedger=async()=>101;
  assert.equal((await c.TXPL.probeHash('HASH',100,proof)).state,'pending');
  const states=await c.TXPL.reconcileSigned([{hash:'HASH',proof}],100,{maxMs:5000});assert.equal(states.get('HASH').state,'unresolved');
 });
}
test('authoritative full-range absence permits expiry only with safe sequence state',async()=>{
 const c=ctx();let sequence=10;const queries=[];c.TXPL.validatedLedger=async()=>101;
 c.TXPL.request=async q=>{queries.push(q);if(q.command==='tx')throw notFound(true);return {result:{validated:true,ledger_index:101,account_data:{Sequence:sequence}}};};
 const r=await c.TXPL.probeHash('HASH',100,proof);assert.equal(r.state,'expired');assert.equal(r.absenceProven,true);assert.deepEqual([queries[0].min_ledger,queries[0].max_ledger],[90,100]);
 sequence=11;assert.equal((await c.TXPL.probeHash('HASH',100,proof)).state,'pending');assert.equal((await c.TXPL.probeHash('HASH',100,{})).state,'pending');
});
test('validated exact hash wins; missing metadata is never a failure proof',async()=>{
 const c=ctx();c.TXPL.request=async()=>({result:{validated:true,meta:{TransactionResult:'tesSUCCESS'}}});assert.equal((await c.TXPL.probeHash('HASH',100,proof)).state,'validated-success');
 c.TXPL.request=async()=>({result:{validated:true}});assert.equal((await c.TXPL.probeHash('HASH',100,proof)).state,'pending');
});
test('Ticket expiry requires the original Ticket to remain in a validated snapshot',async()=>{
 const c=ctx();let tickets=[{TicketSequence:77}];c.TXPL.validatedLedger=async()=>101;c.TXPL.request=async q=>{if(q.command==='tx')throw notFound(true);return {result:{validated:true,ledger_index:101,account_objects:tickets}};};
 assert.equal((await c.TXPL.probeHash('HASH',100,{...proof,ticketSequence:77})).state,'expired');tickets=[];assert.equal((await c.TXPL.probeHash('HASH',100,{...proof,ticketSequence:77})).state,'pending');
});
for(const name of ['cancelQueued','cancelAll']) test(`${name}: unresolved Ticket setup cannot cause serial fallback`,async()=>{
 const c=ctx();let sends=0;c.Skyfall._mkTickets=async()=>{throw new Error('TicketCreate unresolved');};c.Wallet.signAndSubmit=async()=>{sends++;return {signed:true};};c.XRPL.req=async()=>({result:{offers:[{seq:1},{seq:2}]}});
 const ui= name==='cancelQueued'?methods(c,'  async cancelQueued() {','  // ── open-order row'):methods(c,'  async cancelAll() {','\n};\n\nconst Swap');
 Object.assign(ui,{_queue:new Set([1,2]),_offers:{1:{},2:{}},_markOO(){},_removeOO(){},loadOpen(){}});await ui[name]();assert.equal(sends,0);assert(c.messages.some(m=>/unresolved/.test(m[0])));
});
test('new Tickets cleaned up on preparation failure; critical mode is released',async()=>{
 const c=ctx();const releases=[];c.Skyfall._mkTickets=async()=>[1,2];c.Skyfall._release=async(t,o)=>{releases.push({t,o});return [];};c.TXPL.exclusive=async()=>{throw new Error('network disconnected');};c.TXPL.invalidate=()=>{};
 const r=await c.LocalAdapter.signSubmitBatch([{tx:{}},{tx:{}}],{isCancel:true});assert.equal(r.blocked,true);assert.equal(releases.length,1);assert.equal(releases[0].o.afterLedger,0);assert.equal(c.XRPL.isTxCritical(),false);
});
test('all signatures failing also cleans up created Tickets',async()=>{
 const c=ctx();let releases=0;c.Skyfall._mkTickets=async()=>[1,2];c.Skyfall._release=async()=>{releases++;return [];};c.LocalAdapter.wallet.sign=()=>{throw new Error('invalid tx');};c.TXPL.exclusive=async(_,fn)=>fn(client());
 const r=await c.LocalAdapter.signSubmitBatch([{tx:{}},{tx:{}}],{isCancel:true});assert.equal(r.failed.length,2);assert.equal(releases,1);
});
test('Stop before submission creates no network writes and safely releases Tickets',async()=>{
 const c=ctx();let writes=0;const releases=[];c.Skyfall._mkTickets=async()=>[1,2];c.Skyfall._release=async(t,o)=>{releases.push(o);return [];};
 c.TXPL.exclusive=async(_,fn)=>{const cl=client();const req=cl.request;cl.request=async q=>{if(q.command==='submit')writes++;return req(q);};return fn(cl);};
 const r=await c.LocalAdapter.signSubmitBatch([{tx:{}},{tx:{}}],{isCancel:true,stop:()=>true});assert.equal(writes,0);assert.equal(r.failed.length,2);assert.equal(releases[0].afterLedger,0);
});
test('normal batch succeeds and captures recovery proof before submission',async()=>{
 const c=ctx();let i=0,seen=0,writes=0;c.LocalAdapter.wallet.sign=()=>({hash:'HASH'+(++i),tx_blob:'BLOB'+i});c.TXPL.exclusive=async(_,fn)=>{const cl=client(),req=cl.request;cl.request=async q=>{if(q.command==='submit'){writes++;assert.equal(seen,2);}return req(q);};return fn(cl);};
 c.TXPL.reconcileSigned=async entries=>new Map(entries.map(e=>{assert.equal(e.proof.firstLedger,99);return [e.hash,{state:'validated-success'}];}));
 const r=await c.LocalAdapter.signSubmitBatch([{tx:{}},{tx:{}}],{onSigned:()=>seen++});assert.equal(r.ok,2);assert.equal(r.unresolved.length,0);assert.equal(writes,2);
});
test('Ticket release refuses writes while expiry is unproven',async()=>{
 const c=ctx();let writes=0;c.Wallet.signAndSubmit=async()=>{writes++;};const sky=methods(c,'  async _release(tickets, opts = {}) {','  // ── 4. The run');sky._liveTickets=async()=>[1,2];sky._waitLedgerPast=async()=>false;
 const left=await sky._release([1,2],{afterLedger:100});assert.equal(left.length,2);assert.equal(writes,0);
});
test('validated TicketCreate metadata works without lagging account_objects',async()=>{
 const c=ctx();let reads=0;const sky=methods(c,'  async _mkTickets(count) {','  // Cancel unused Tickets');sky.ACCOUNT_LIMIT=250;sky._liveTickets=async()=>{reads++;return [5];};c.Wallet.signAndSubmit=async()=>({signed:true,txid:'TICKETS',code:'tesSUCCESS'});
 c.TXPL.request=async()=>({result:{validated:true,meta:{TransactionResult:'tesSUCCESS',AffectedNodes:[10,11].map(n=>({CreatedNode:{LedgerEntryType:'Ticket',NewFields:{Account:'rMock',TicketSequence:n}}}))}}});
 assert.deepEqual(Array.from(await sky._mkTickets(2)),[10,11]);assert.equal(reads,1);
});
test('unresolved TicketCreate cannot appropriate other concurrently created Tickets',async()=>{
 const c=ctx();let reads=0,releases=0;const sky=methods(c,'  async _mkTickets(count) {','  // Cancel unused Tickets');sky.ACCOUNT_LIMIT=250;sky._liveTickets=async()=>++reads===1?[]:[10,11];sky._release=async()=>releases++;c.Wallet.signAndSubmit=async()=>({signed:false,txid:'TICKETS',unresolved:true});c.TXPL.request=async()=>{throw notFound(false);};
 await assert.rejects(()=>sky._mkTickets(2),/unresolved/);assert.equal(releases,0);
});
test('NFT unresolved outcomes are visible, saved, and block replacement after reload',async()=>{
 const storage={},c=ctx(storage),n=nft(c);let calls=0;c.LocalAdapter.signSubmitBatch=async()=>{calls++;return {done:[],failed:[],unresolved:[{id:'NFT1',txHash:'HASH1',txProof:proof},{id:'NFT2',txHash:'HASH2',txProof:proof}]};};
 await n._runSel('send',['NFT1','NFT2'],'rDest');assert.equal(Object.keys(n._sel).length,2);assert.equal(c.messages.at(-1)[1],'work');assert.match(c.messages.at(-1)[0],/unresolved/);assert(!c.messages.at(-1)[0].includes('✓'));assert.equal(Object.keys(storage.nftPendingWrites).length,2);
 const c2=ctx(storage),n2=nft(c2);c2.TXPL.resolveHash=async()=>({state:'unresolved'});c2.LocalAdapter.signSubmitBatch=async()=>{throw new Error('must not replace');};let serial=0;c2.Wallet.signAndSubmit=async()=>{serial++;};await n2._runSel('send',['NFT1','NFT2'],'rDest');assert.equal(serial,0);assert.equal(Object.keys(n2._sel).length,2);
});
test('NFT pending hashes persist before the first submit, then clear on validated success',async()=>{
 const c=ctx(),n=nft(c);let i=0;c.LocalAdapter.wallet.sign=()=>({hash:'HASH'+(++i),tx_blob:'MOCK'});c.TXPL.exclusive=async(_,fn)=>{const cl=client(),req=cl.request;cl.request=async q=>{if(q.command==='submit')assert.equal(Object.keys(c.storage.nftPendingWrites).length,2);return req(q);};return fn(cl);};
 c.TXPL.reconcileSigned=async entries=>new Map(entries.map(e=>[e.hash,{state:'validated-success'}]));await n._runSel('send',['NFT1','NFT2'],'rDest');assert.equal(Object.keys(c.storage.nftPendingWrites).length,0);assert.match(c.messages.at(-1)[0],/^2 sent/);
});
test('unexpected exception after an NFT signature preserves the recovery record',async()=>{
 const c=ctx(),n=nft(c);c.LocalAdapter.signSubmitBatch=async(items,opts)=>{opts.onSigned({ctx:items[0],hash:'HASH1',proof});throw new Error('unexpected post-submit failure');};
 await n._runSel('send',['NFT1','NFT2'],'rDest');assert.equal(c.storage.nftPendingWrites['rMock:NFT1'].hash,'HASH1');assert.equal(n._sel.NFT1,1);assert.match(c.messages.at(-1)[0],/unresolved/);
});
test('blocked batch preserves a previously captured NFT hash',async()=>{
 const c=ctx(),n=nft(c);c.LocalAdapter.signSubmitBatch=async(items,opts)=>{opts.onSigned({ctx:items[0],hash:'HASH1',proof});return {blocked:true,done:[],failed:[],unresolved:[]};};
 await n._runSel('send',['NFT1','NFT2'],'rDest');assert.equal(c.storage.nftPendingWrites['rMock:NFT1'].hash,'HASH1');assert.match(c.messages.at(-1)[0],/unresolved/);
});
test('a previously confirmed NFT write is reported, never silently sent again',async()=>{
 const c=ctx({nftPendingWrites:{'rMock:NFT1':{hash:'OLD',proof}}}),n=nft(c);let writes=0;c.TXPL.resolveHash=async()=>({state:'validated-success'});c.Wallet.signAndSubmit=async()=>{writes++;};
 await n._runSel('send',['NFT1'],'rDest');assert.equal(writes,0);assert.match(c.messages.at(-1)[0],/previous writes confirmed/);assert.equal(Object.keys(c.storage.nftPendingWrites).length,0);
});
test('single-NFT controls cannot bypass an unresolved batch recovery hold',async()=>{
 const c=ctx({nftPendingWrites:{'rMock:NFT1':{hash:'OLD',proof}}});c.NFT=nft(c);let calls=0;c.WalletAdapters={local:{signAndSubmit:async()=>{calls++;return {signed:true};}}};c.TXPL.resolveHash=async()=>({state:'unresolved'});
 const a=source.indexOf('  async signAndSubmit(txjson, opts = {}) {',source.indexOf('const Wallet = {')),b=source.indexOf('  async connect()',a);
 const w=vm.runInContext('({'+source.slice(a,b)+'})',c);w.addr='rMock';w.walletType='local';
 const r=await w.signAndSubmit({TransactionType:'NFTokenBurn',NFTokenID:'NFT1'});assert.equal(r.unresolved,true);assert.equal(calls,0);
});
function swapContext() {
 const c=ctx();c.setTimeout=setTimeout;c.clearTimeout=clearTimeout;
 const elements={};c.$=id=>elements[id]||(elements[id]={value:'',textContent:'',innerHTML:'TRADE',style:{},classList:{add(){},remove(){},contains(){return false;},toggle(){}},querySelectorAll:()=>[]});
 c.$('amtInput').value='1';c.elements=elements;c.window={};c.document.querySelectorAll=()=>[];
 c.token={issuer:'rIssuer',currency:'TOK'};c.TK=()=>c.token;c.TKSYM=()=> 'TOK';c.curCode=x=>x;c.fmt=(n,d)=>Number(n).toFixed(d);c.tokPrec=String;c.xrpl.xrpToDrops=x=>String(Math.floor(Number(x)*1e6));
 c.pool={xrp:1000,tok:100000,fee:0,_tkey:'rIssuer|TOK'};
 c.Data={_poolFallback:()=>c.pool,getPool:async()=>c.pool,bookQuote:async()=>null};
 c.Confirm={close(){},show:(title,lines,fn)=>{c.confirmAction=fn;}};
 c.Wallet.refreshTrustline=async()=>true;c.Wallet.hasTrustline=()=>true;c.Wallet._tokBal=1000;
 c.sent=[];c.Wallet.signAndSubmit=async tx=>{c.sent.push(tx);return {signed:true,code:'tesSUCCESS',txid:'HASH'};};
 vm.runInContext(source.slice(source.indexOf('const Busy = {'),source.indexOf('// Escape, and a click'))+'\nglobalThis.Busy=Busy;',c);
 vm.runInContext(source.slice(source.indexOf('const Swap = {'),source.indexOf('const AMM_FLAGS ='))+'\nglobalThis.Swap=Swap;',c);
 return c;
}
test('foreground quote promotes an existing background AMM read during backpressure, with one shared request',async()=>{
 const c=ctx();c.setTimeout=setTimeout;c.clearTimeout=clearTimeout;assert.equal(typeof c.XRPL._readDeadline,'function');
 let calls=0;c.XRPL.get=async()=>({request:async()=>{calls++;return {result:{amm:{}}};}});c.XRPL._backpressureUntil=Date.now()+60000;
 const query={command:'amm_info',asset:{currency:'TOK',issuer:'rIssuer'},asset2:{currency:'XRP'}};
 const background=c.XRPL.req(query);await new Promise(setImmediate);assert.equal(calls,0);
 const foreground=c.XRPL.req(query,{foreground:true,timeoutMs:500});await foreground;await background;assert.equal(calls,1);assert.equal(c.XRPL._active,0);
 clearTimeout(c.XRPL._pumpTimer);
});
test('foreground deadline rejects a slow read without resuming the caller when its response finally arrives',async()=>{
 const c=ctx();c.setTimeout=setTimeout;c.clearTimeout=clearTimeout;assert.equal(typeof c.XRPL._readDeadline,'function');let finish,continued=false;
 c.XRPL.get=async()=>({request:()=>new Promise(r=>finish=r)});
 await assert.rejects(c.XRPL.req({command:'amm_info'},{foreground:true,timeoutMs:15}).then(()=>{continued=true;}),/timed out/);
 finish({result:{}});await new Promise(setImmediate);assert.equal(continued,false);assert.equal(c.XRPL._flights.size,0);
});
for(const mode of ['buy','sell']) test(`book quote ${mode} reads only its relevant side`,async()=>{
 const c=swapContext(),queries=[];c.XRPL.req=async(q,opts)=>{queries.push({q,opts});return {result:{offers:mode==='buy'?[{TakerGets:{value:'200'},TakerPays:'2000000'}]:[{TakerGets:'2000000',TakerPays:{value:'200'}}]}};};
 const data=methods(c,'  async bookQuote(mode, amt', '\n  async account(addr)');
 const r=await data.bookQuote(mode,mode==='buy'?1:100,{foreground:true,timeoutMs:12000});
 assert.equal(queries.length,1);assert.equal(queries[0].opts.foreground,true);assert.equal(queries[0].q.taker_gets.currency,mode==='buy'?'TOK':'XRP');assert.equal(r.out,mode==='buy'?100:1);assert.equal(r.filled,true);
});
test('estimate paints cached amount immediately and refreshes AMM and book concurrently',async()=>{
 const c=swapContext();let finishPool,finishBook,poolCalls=0,bookCalls=0;
 c.Data.getPool=()=>{poolCalls++;return new Promise(r=>finishPool=r);};c.Data.bookQuote=()=>{bookCalls++;return new Promise(r=>finishBook=r);};
 const p=c.Swap.estimate();assert(Number(c.$('estOut').value)>99);assert.equal(c.Swap._lastEst,null);assert.deepEqual([poolCalls,bookCalls],[1,1]);
 finishPool(c.pool);finishBook({out:105,impact:0,filled:true});const r=await p;assert.equal(r.out,105);assert.equal(c.Swap._lastEst.out,105);
});
test('late quote cannot overwrite a changed amount or token',async()=>{
 const c=swapContext();let release;c.Data.getPool=()=>new Promise(r=>release=r);
 const old=c.Swap.estimate();c.$('amtInput').value='2';c.Data.getPool=async()=>c.pool;const fresh=await c.Swap.estimate();
 release(c.pool);assert.equal(await old,null);assert.equal(c.Swap._lastEst.amt,2);assert.equal(c.Swap._lastEst.out,fresh.out);
 let releaseToken;c.Data.getPool=()=>new Promise(r=>releaseToken=r);const tokenQuote=c.Swap.estimate();c.token={issuer:'rOther',currency:'OTHER'};releaseToken(c.pool);assert.equal(await tokenQuote,null);
});
test('fresh trade quote refuses a stale pool fallback on transport failure',async()=>{
 const c=swapContext();c.Data.getPool=async(force,opts)=>{assert.equal(force,true);assert.equal(opts.strict,true);throw new Error('overload');};
 await assert.rejects(c.Swap.estimate({fresh:true}),/Quote unavailable/);assert.equal(c.Swap._lastEst,null);
});
for(const degen of [false,true]) test(`${degen?'DEGEN':'normal'} buy signs once with unchanged 0.009% cap and FOK+sell flags`,async()=>{
 const c=swapContext();c.Swap.degen=degen;
 // No background timers are needed in this flow; Busy still receives a cancellable timer.
 c.setTimeout=(fn,ms)=>ms===4000?0:setTimeout(fn,ms);
 await c.Swap.confirm();if(!degen){assert.equal(c.sent.length,0);await c.confirmAction();}
 assert.equal(c.sent.length,1);const tx=c.sent[0];assert.equal(tx.TakerGets,'1000000');assert.equal(tx.Flags,262144|524288);
 const expected=c.Swap._ammEstimate(c.pool,'buy',1).out*(1-0.009/100);assert.equal(Number(tx.TakerPays.value),expected);assert.equal(c.Swap._preparing,false);assert.equal(c.Swap._busy,false);assert.equal(c.Busy.isBusy('order'),false);
});
test('DEGEN preparation failure is visible, clears the spinner, and submits nothing',async()=>{
 const c=swapContext();c.Swap.degen=true;c.Data.bookQuote=async()=>{throw new Error('Quote request timed out: book_offers');};
 await c.Swap.confirm();assert.equal(c.sent.length,0);assert.equal(c.Swap._preparing,false);assert.equal(c.$('ckptExecBtn').disabled,false);assert(c.messages.some(m=>/Quote unavailable/.test(m[0])));
});
test('double tap during DEGEN quote preparation cannot produce two orders',async()=>{
 const c=swapContext();c.Swap.degen=true;c.setTimeout=(fn,ms)=>ms===4000?0:setTimeout(fn,ms);let release;c.Wallet.refreshTrustline=()=>new Promise(r=>release=r);
 const first=c.Swap.confirm();await c.Swap.confirm();assert.equal(c.sent.length,0);release(true);await first;assert.equal(c.sent.length,1);
});
test('changing wallet during quote preparation prevents signing',async()=>{
 const c=swapContext();c.Swap.degen=true;let release;c.Wallet.refreshTrustline=()=>new Promise(r=>release=r);
 const p=c.Swap.confirm();c.Wallet.addr='rOther';release(true);await p;assert.equal(c.sent.length,0);assert(c.messages.some(m=>/inputs changed/.test(m[0])));
});
test('queued local signing stops if wallet changes or locks during autofill, without a retry',async()=>{
 const c=ctx();let attempts=0,signs=0,writes=0;c.LocalAdapter.wallet.sign=()=>{signs++;return {hash:'H',tx_blob:'B'};};
 c.TXPL.exclusive=async(_,fn)=>{attempts++;const cl=client();cl.autofill=async tx=>{c.LocalAdapter.clear();return {...tx,Sequence:10,LastLedgerSequence:120};};cl.submitAndWait=async()=>{writes++;};return fn(cl);};
 const r=await c.LocalAdapter.signAndSubmit({TransactionType:'AccountSet'},{noVerify:true});assert.equal(r.signed,false);assert.deepEqual([attempts,signs,writes],[1,0,0]);assert(c.messages.some(m=>/Wallet changed or locked/.test(m[0])));
});
