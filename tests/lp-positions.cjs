// Read-only LP regression checks: real application methods, fake RPC and clock. Never signs.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const flush = () => new Promise(setImmediate), never = () => new Promise(() => {});
const lp = (account = 'pool-A', balance = '10', currency = '03' + 'A'.repeat(38)) => ({ account, currency, balance });
const info = (l = lp()) => ({ account:l.account, lpToken:{issuer:l.account,currency:l.currency,value:'100'},lpSupply:100,fee:300,aLabel:'XRP',bLabel:'TOK',a:{xrp:true,label:'XRP',amount:1000},b:{xrp:false,label:'TOK',amount:5000,currency:'TOK',issuer:'issuer-A'} });
function ctx() {
 let time = 1791161000000, seq = 0; const timers = new Map(), els = {}, logs = [], calls = [];
 const el = id => els[id] || (els[id] = { innerHTML:'',textContent:'',children:[],style:{},classList:{toggle(){},contains:()=>false},disabled:false });
 const c = vm.createContext({ console,Map,Set,Promise,Date,Math,Number,JSON,now:()=>time,
  setTimeout:(fn,ms)=>{timers.set(++seq,{fn,ms});return seq;},clearTimeout:id=>timers.delete(id),
  setInterval:()=>1,clearInterval(){},$ : el,document:{body:el('body'),querySelectorAll:()=>[]},
  TK:()=>c.token,TKSYM:()=>c.token.currency,curCode:x=>x,curDisplay:x=>x,short:x=>x,
  isLPCurrency:x=>typeof x==='string'&&x.length===40&&/^03/i.test(x),
  fmt:(v,n)=>Number(v).toFixed(n==null?2:n),t:x=>x,I18N:{t:x=>x},Tape:{_e:s=>String(s).replace(/[&<>"']/g,'_')},
  DBG:Object.fromEntries(['info','warn','error'].map(k=>[k,(...a)=>logs.push([k,...a])])),
  toast:(...a)=>logs.push(a),lsGet:(_,d)=>d,lsSet(){},
  Wallet:{addr:'wallet-A',_balanceGen:0},App:{tab:'wallet'},UI:{tokenRow:t=>`<div>${t.ticker}:${t.balance}</div>`},
  Portfolio:{reset(){},update(){}},Swap:{updateBalance(){}},
  XRPL:{},COACH:{},CONFIG:{rpcNodes:['mock']}
 });
 c.token={issuer:'issuer-A',currency:'TOK'};
 const method=(start,end)=>{const a=source.indexOf(start),b=source.indexOf(end,a);assert(a>=0&&b>a,start);return vm.runInContext('({'+source.slice(a,b)+'})',c);};
 c.XRPL._readDeadline=method('  _readDeadline(promise, r, ms) {','  req(r, opts = {}) {')._readDeadline;
 c.respond=async q=>q.command==='account_info'?{result:{account_data:{Balance:'100000000',OwnerCount:1}}}:{result:{lines:[lp()],ledger_hash:'LEDGER',validated:true}};
 c.XRPL.req=(q,o={})=>{calls.push({q,o});return c.XRPL._readDeadline(Promise.resolve().then(()=>c.respond(q,o)),q,o.timeoutMs);};
 c.Data=Object.assign({},method('  // One bounded, paginated trustline snapshot per wallet.','  async accountTrades('),method('  // ── generic AMM helpers','  async spotXRP()'));
 c.Data.getPool=async()=>({xrp:1000,tok:5000,fee:300,lpToken:info().lpToken});
 vm.runInContext(source.slice(source.indexOf('const Pools = {'),source.indexOf('// NFT Vault —'))+'\nglobalThis.Pools=Pools;',c);
 const start=source.indexOf('const AMM = {');
 c.AMM=vm.runInContext('({'+source.slice(source.indexOf("  tab: 'deposit',",start),source.indexOf('  onDepMode() {',start))+'})',c);c.AMM._applyLabels=()=>{};
 c.Data.poolByAccount=async()=>info();
 c.el=el;c.els=els;c.logs=logs;c.calls=calls;c.timers=timers;c.method=method;
 c.advance=ms=>time+=ms;c.fire=ms=>{time+=ms;for(const [id,t] of [...timers])if(t.ms<=ms){timers.delete(id);t.fn();}};
 return c;
}
function wallet(c) {
 const a=source.indexOf('  async refresh(_attempt) {'),b=source.indexOf('  // ── Live balances',a);
 Object.assign(c.Wallet,vm.runInContext('({'+source.slice(a,b)+'})',c),c.method('  async _refreshLPBalance(', '  renderPending() {'));
 Object.assign(c.Wallet,{_applyTrustlineUI(){},_renderReserve(){},applyPill(){}});
 return c.Wallet;
}

test('LP candidates paint in both Wallet and Pools before the first pool lookup completes',async()=>{
 const c=ctx();let resolve;c.Data.poolByAccount=()=>new Promise(r=>resolve=r);
 const run=c.Pools.renderMine();await flush();assert.match(c.el('walletLPList').innerHTML,/10\.000000/);assert.match(c.el('poolsMine').innerHTML,/Pool pool-A/);
 resolve(info());await run;assert.match(c.el('walletLPList').innerHTML,/XRP \/ TOK/);assert.equal(c.Pools._positions[0].share,.1);assert.equal(c.Pools._positions[0].canAct,true);
});
test('a stalled first pool does not prevent a second pool detail from appearing',async()=>{
 const c=ctx();const second=lp('pool-B','20','03'+'B'.repeat(38));let resolve;
 c.respond=async()=>({result:{lines:[lp(),second],ledger_hash:'H'}});
 c.Data.poolByAccount=a=>a==='pool-A'?new Promise(r=>resolve=r):Promise.resolve(info(second));
 const run=c.Pools.renderMine();await flush();assert.equal(c.Pools._positions[1].infoReady,true);assert.match(c.el('walletLPList').innerHTML,/20\.000000/);
 resolve(null);await run;assert.doesNotMatch(c.el('poolsMine').innerHTML,/btn-spin/);assert.match(c.el('poolsMine').innerHTML,/Refresh LP positions/);
});
test('an unavailable account_lines clears the spinner after the deadline and never claims no positions',async()=>{
 const c=ctx();c.respond=never;const run=c.Pools.renderMine();await flush();c.fire(12000);await run;
 assert.doesNotMatch(c.el('poolsMine').innerHTML,/btn-spin|No LP positions yet/);assert.match(c.el('poolsMine').innerHTML,/Please retry/);assert.equal(c.Data._lineSnapshots.size,0);
});
test('failed refresh preserves only that wallet’s last-known LP balances and labels them stale',async()=>{
 const c=ctx();await c.Pools.renderMine();c.respond=async()=>{throw Error('overload');};await c.Pools.renderMine(true);
 assert.match(c.el('poolsMine').innerHTML,/last-known/);assert.match(c.el('poolsMine').innerHTML,/10\.000000/);
 c.Wallet.addr='wallet-B';await c.Pools.renderMine();assert.doesNotMatch(c.el('poolsMine').innerHTML,/10\.000000|pool-A/);
});
test('repeated navigation and refresh taps share a single LP scan',async()=>{
 const c=ctx();let resolve;c.respond=()=>new Promise(r=>resolve=r);const a=c.Pools.renderMine(),b=c.Pools.renderMine(true);assert.equal(a,b);await flush();assert.equal(c.calls.length,1);
 resolve({result:{lines:[],ledger_hash:'H'}});await a;assert.match(c.el('walletLPList').innerHTML,/No LP positions yet/);
});
test('trustlines beyond page one are included, ledger-pinned and deduplicated',async()=>{
 const c=ctx();c.respond=async q=>q.marker?{result:{lines:[{account:'token',currency:'TOK',balance:'1'},lp()],ledger_hash:'H',ledger_index:100}}:{result:{lines:[{account:'token',currency:'TOK',balance:'1'}],ledger_hash:'H',ledger_index:100,marker:'next'}};
 const s=await c.Data.accountLines('wallet-A');assert.equal(s.lines.length,2);assert.equal(c.calls[1].q.ledger_hash,'H');assert.equal(c.calls[1].q.ledger_index,undefined);assert.equal(c.calls[1].q.marker,'next');
});
test('wallet and LP readers share the same trustline request',async()=>{
 const c=ctx();let resolve;c.respond=()=>new Promise(r=>resolve=r);const a=c.Data.accountLines('wallet-A'),b=c.Data.accountLines('wallet-A');assert.equal(a,b);await flush();assert.equal(c.calls.length,1);resolve({result:{lines:[]}});await a;
});
test('page two failure cannot replace a complete saved snapshot with a partial list',async()=>{
 const c=ctx();const prior=await c.Data.accountLines('wallet-A');c.respond=async q=>{if(q.marker)throw Error('overload');return {result:{lines:[],ledger_hash:'H',marker:'more'}};};
 await assert.rejects(c.Data.accountLines('wallet-A'),/overload/);assert.equal(c.Data._lineSnapshots.get('wallet-A'),prior);
});
for(const [name,response] of [
 ['repeated marker',q=>({result:{lines:[],ledger_hash:'H',marker:'same'}})],
 ['missing ledger',q=>({result:{lines:[],marker:'same'}})],
 ['changed ledger',q=>({result:{lines:[],ledger_hash:q.marker?'OTHER':'H',marker:q.marker?undefined:'next'}})],
 ['unvalidated response',q=>({result:{lines:[],validated:false}})],
 ['malformed response',q=>({result:{}})]
])test('incomplete trustline scan is rejected: '+name,async()=>{const c=ctx();c.respond=async q=>response(q);await assert.rejects(c.Data.accountLines('wallet-A'));assert.equal(c.Data._lineSnapshots.size,0);});
test('trustline pagination uses one total deadline rather than a new deadline per page',async()=>{
 const c=ctx();c.respond=async q=>{c.advance(7000);return {result:{lines:[],ledger_hash:'H',marker:q.marker?'third':'second'}};};await assert.rejects(c.Data.accountLines('wallet-A'),/timed out/);assert.equal(c.calls[0].o.timeoutMs,12000);assert.equal(c.calls[1].o.timeoutMs,5000);assert.equal(c.calls.length,2);
});
test('failed account_info does not hide independently confirmed LP trustlines',async()=>{
 const c=ctx();c.respond=async q=>{if(q.command==='account_info')throw Error('too busy');return {result:{lines:[lp()],ledger_hash:'H'}};};const account=await c.Data.account('wallet-A');assert.equal(account.partial,true);assert.equal(account.lines.length,1);await c.Pools.renderMine();assert.match(c.el('walletLPList').innerHTML,/10\.000000/);
});
test('old wallet completion cannot overwrite the newly selected wallet’s LP list',async()=>{
 const c=ctx();let resolve;c.respond=q=>q.account==='wallet-A'?new Promise(r=>resolve=r):Promise.resolve({result:{lines:[]}});
 const old=c.Pools.renderMine();await flush();c.Wallet.addr='wallet-B';await c.Pools.renderMine();resolve({result:{lines:[lp()]}});await old;assert.equal(c.Pools._positionsOwner,'wallet-B');assert.doesNotMatch(c.el('walletLPList').innerHTML,/10\.000000/);
});
test('a mismatched LP currency or issuer never enables a pool action or invents a share',async()=>{
 const c=ctx();c.Data.poolByAccount=async()=>info(lp('different-pool'));await c.Pools.renderMine();assert.equal(c.Pools._positions[0].canAct,false);assert.equal(c.Pools._positions[0].share,null);assert.equal(c.Pools._positions[0].infoReady,false);
});
test('late active-pool metadata cannot update LP balance after a token switch',async()=>{
 const c=ctx(),w=wallet(c);let resolve;c.Data.getPool=()=>new Promise(r=>resolve=r);w._lpBal=null;const run=w._refreshLPBalance([lp()],'wallet-A',0,'issuer-A|TOK');c.token={issuer:'issuer-B',currency:'OTHER'};resolve({lpToken:info().lpToken});await run;assert.equal(w._lpBal,null);
});
test('Wallet renders token holdings and releases its busy lock while AMM metadata is hung',async()=>{
 const c=ctx(),w=wallet(c);c.Data.getPool=never;c.Pools.renderMine=()=>{};let finished=false;w.refresh().then(()=>finished=true);await flush();assert.equal(finished,true);assert.equal(w._busy,false);assert.equal(w._lines.length,1);c.fire(8000);await flush();assert.equal(w._lpBal,null);
});
test('old balance refresh cannot apply after wallet A switches to B and back to A',async()=>{
 const c=ctx(),w=wallet(c);let resolve;c.Data.account=()=>new Promise(r=>resolve=r);const run=w.refresh();w._balanceGen+=2;resolve({info:{Balance:'999999999'},lines:[],partial:false});await run;assert.equal(w._xrpBal,undefined);
});
test('AMM screen reads LP holdings without waiting on Wallet.refresh/account_info',async()=>{
 const c=ctx();c.Wallet.refresh=()=>{throw Error('must not wait for full wallet');};await c.AMM.render();assert.equal(c.el('amm_lp').textContent,'10.000000');assert.equal(c.el('amm_share').textContent,'10.0000%');assert.equal(c.el('voteBtn').disabled,false);assert(c.calls.every(x=>x.q.command==='account_lines'));
});
test('AMM screen deadline exposes retry and keeps voting disabled when the pool is unavailable',async()=>{
 const c=ctx();c.Data.getPool=never;const run=c.AMM.render();await flush();c.fire(12000);await run;assert.match(c.el('amm_liq').innerHTML,/Please retry/);assert.equal(c.el('voteBtn').disabled,true);
});
test('AMM screen drops late pool responses after the active token changes',async()=>{
 const c=ctx();let resolve;c.Data.getPool=()=>new Promise(r=>resolve=r);const run=c.AMM.render();c.token={issuer:'issuer-B',currency:'NEW'};resolve({xrp:999,tok:123,fee:300,lpToken:info().lpToken});await run;assert.equal(c.el('amm_xrp').textContent,'—');assert.equal(c.calls.length,0);
});

test('the real pool lookup is foreground, bounded, and retains balance rows when details time out',async()=>{
 const c=ctx();c.Data.poolByAccount=c.method('  // ── generic AMM helpers','  async spotXRP()').poolByAccount;
 c.respond=async q=>q.command==='amm_info'?never():{result:{lines:[lp()]}};
 const run=c.Pools.renderMine();await flush();const q=c.calls.find(x=>x.q.command==='amm_info');assert.equal(q.o.foreground,true);assert.equal(q.o.timeoutMs,8000);assert.equal(q.q.account,undefined);assert.equal(q.q.ledger_index,'validated');
 c.fire(8000);await run;assert.match(c.el('poolsMine').innerHTML,/10\.000000/);assert.doesNotMatch(c.el('poolsMine').innerHTML,/btn-spin/);assert.equal(c.Pools._positions[0].share,null);
});
test('chart balance polling does not start hidden LP-position scans',async()=>{
 const c=ctx(),w=wallet(c);c.App.tab='trades';let scanned=0;c.Pools.renderMine=()=>scanned++;await w.refresh();assert.equal(scanned,0);
});
test('an unfunded wallet is an authoritative empty trustline result',async()=>{
 const c=ctx();c.respond=async()=>{const e=Error('not found');e.data={error:'actNotFound'};throw e;};await c.Pools.renderMine();assert.match(c.el('poolsMine').innerHTML,/No LP positions yet/);assert.doesNotMatch(c.el('poolsMine').innerHTML,/Please retry/);
});
test('disconnect immediately clears wallet-specific LP rows and actions',async()=>{
 const c=ctx();await c.Pools.renderMine();c.Wallet.addr=null;await c.Pools.renderMine();assert.equal(c.Pools._positionsOwner,null);assert.equal(c.Pools._positions.length,0);assert.doesNotMatch(c.el('walletLPList').innerHTML,/10\.000000|pool-A/);
});

test('a newer wallet snapshot updates LP balances inside the normal refresh cooldown',async()=>{
 const c=ctx();await c.Pools.renderMine();c.advance(1000);c.Data._lineSnapshots.set('wallet-A',{lines:[lp('pool-A','25')],ts:c.now()});await c.Pools.renderMine();assert.match(c.el('walletLPList').innerHTML,/25\.000000/);
});
