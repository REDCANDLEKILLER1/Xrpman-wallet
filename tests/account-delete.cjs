const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync(require('node:path').join(__dirname,'../account-delete.js'),'utf8');
function setup(change=()=>{}) {
  const events=[], memory=new Map(), elements={adGo:{disabled:false},adOwn:{checked:true},adWords:{value:'DELETE'},adStatus:{textContent:''}};
  const hash='A'.repeat(64), ledgerHash='B'.repeat(64);
  const source={Account:'rSource',Flags:0,Sequence:100,OwnerCount:0,Balance:'1000000'};
  const dest={Account:'rDest',Flags:0};
  const info={network_id:0,load_factor:1,validated_ledger:{hash:ledgerHash,seq:1000,age:1,reserve_inc_xrp:0.2}};
  const state={source,dest,info,objects:[],marker:undefined,mismatch:false,submitError:false,result:{state:'validated-success'}};
  const client={async request(q){
    events.push(q);
    if(q.command==='server_info') return {result:{info}};
    if(q.command==='submit') {if(state.submitError) throw Error('timeout'); return {result:{engine_result:'tesSUCCESS'}};}
    return {result:{validated:true,ledger_hash:state.mismatch?'C'.repeat(64):ledgerHash,
      account_data:q.account==='rSource'?source:dest,account_objects:state.objects,marker:state.marker}};
  }};
  const signer={sign(tx){events.push({signed:tx});return {hash,tx_blob:'signed-blob'};}};
  const ctx={console,Map,BigInt,Set,Date,Error,Number,String,JSON,Array,
    Lock:{locked:false,vault:()=>[]},Contacts:{all:()=>[]},
    Wallet:{addr:'rSource',walletType:'local',async disconnect(){events.push('disconnect');this.addr=null;}},
    LocalAdapter:{wallet:signer,addr:'rSource'},xrpl:{isValidClassicAddress:a=>/^r(?:Source|Dest)$/.test(a)},
    localStorage:{getItem:k=>memory.get(k)||null,setItem(k,v){events.push('persist');memory.set(k,v);},removeItem:k=>memory.delete(k)},
    TXPL:{exclusive:async(label,fn)=>fn(client),resolveHash:async()=>state.result},
    XRPL:{enterTxCritical(){},exitTxCritical(){}},$:id=>elements[id],toast(){},Confirm:{close(){}}};
  vm.createContext(ctx);vm.runInContext(code+'\nglobalThis.AD=AccountDelete;',ctx);
  const ad=ctx.AD; ad.session=ad.signer();
  change(state,ctx,elements);
  return {ad,state,ctx,elements,events,memory,client,hash};
}
test('live owner reserve, not a hardcoded 1.2 XRP minimum; net amount uses drops',async()=>{
  const {ad,client}=setup(); const r=await ad.snapshot(client,ad.session,'rDest',0);
  assert.equal(r.fee,'200000');assert.equal(r.receive,'800000');assert.equal(r.tag,0);
});
const blockers=[
 ['same destination',()=>{},'rSource',/different/],
 ['invalid destination',()=>{},'bad',/valid/],
 ['master disabled',s=>s.source.Flags=0x100000,'rDest',/Master key/],
 ['tag required',s=>s.dest.Flags=0x20000,'rDest',/tag/],
 ['deposit auth',s=>s.dest.Flags=0x1000000,'rDest',/authorization/],
 ['disallow XRP',s=>s.dest.Flags=0x80000,'rDest',/discourages/],
 ['young account',s=>s.source.Sequence=745,'rDest',/too new/],
 ['issued NFTs',s=>s.source.MintedNFTokens=1,'rDest',/still exist/],
 ['sponsorship',s=>s.source.SponsoringOwnerCount=1,'rDest',/sponsorships/],
 ['wrong sponsor destination',s=>s.source.Sponsor='rSponsor','rDest',/sponsor/],
 ['trustline',s=>s.objects=[{LedgerEntryType:'RippleState'}],'rDest',/RippleState/],
 ['remaining pages',s=>s.marker={page:2},'rDest',/objects/],
 ['unknown owner count',s=>delete s.source.OwnerCount,'rDest',/objects/],
 ['fee only balance',s=>s.source.Balance='200000','rDest',/exceed/],
 ['snapshot mismatch',s=>s.mismatch=true,'rDest',/mismatch/],
 ['unknown network',s=>s.info.network_id=123,'rDest',/Network/],
 ['stale ledger',s=>s.info.validated_ledger.age=31,'rDest',/Network/],
 ['missing ledger age',s=>delete s.info.validated_ledger.age,'rDest',/Network/],
 ['network load',s=>s.info.load_factor=2,'rDest',/Network/]
];
for(const [name,change,destination,error] of blockers) test('blocks '+name,async()=>{
 const {ad,client,events}=setup(change);await assert.rejects(ad.snapshot(client,ad.session,destination,null),error);
 assert.equal(events.filter(x=>x.signed || x.command==='submit').length,0);
});
test('watch-only and locked sessions cannot sign',()=>{
 const {ad,ctx}=setup();ctx.Wallet.walletType='watch';assert.throws(()=>ad.signer(),/seed/);
 ctx.Wallet.walletType='local';ctx.Lock.locked=true;assert.throws(()=>ad.signer(),/seed/);
});
test('destination tags accept zero and uint32 max; reject malformed/overflow',()=>{
 const {ad}=setup();assert.equal(ad.tag('0'),0);assert.equal(ad.tag('4294967295'),4294967295);
 for(const s of ['-1','1.5','1e3','4294967296','abc']) assert.throws(()=>ad.tag(s));
});
async function ready(f) {f.ad.review=await f.ad.snapshot(f.client,f.ad.session,'rDest',null);}
test('successful deletion: explicit AccountDelete, exact fee/net review, persist before one fail_hard broadcast',async()=>{
 const f=setup();await ready(f);await f.ad.execute();
 const signed=f.events.find(x=>x.signed).signed;
 assert.equal(signed.TransactionType,'AccountDelete');assert.equal(signed.Destination,'rDest');assert.equal(signed.Fee,'200000');
 assert.equal(signed.Sequence,100);assert.equal(signed.LastLedgerSequence,1020);
 const submissions=f.events.filter(x=>x.command==='submit');assert.equal(submissions.length,1);assert.equal(submissions[0].fail_hard,true);
 assert(f.events.indexOf('persist')<f.events.indexOf(submissions[0]));
 assert(f.events.includes('disconnect'));assert.equal(f.ad.pending(),null);
});
test('missing typed confirmation does not sign',async()=>{
 const f=setup();await ready(f);f.elements.adWords.value='delete';await f.ad.execute();assert(!f.events.some(x=>x.signed));
});
test('fee changes invalidate review before signing',async()=>{
 const f=setup();await ready(f);f.state.info.validated_ledger.reserve_inc_xrp=0.3;await f.ad.execute();assert(!f.events.some(x=>x.signed));
});
test('source changes invalidate review before signing',async()=>{
 const f=setup();await ready(f);f.ctx.Wallet.addr='rOther';await f.ad.execute();assert(!f.events.some(x=>x.signed));
});
test('storage failure blocks broadcast',async()=>{
 const f=setup();await ready(f);f.ctx.localStorage.setItem=()=>{throw Error('storage full');};await f.ad.execute();
 assert(!f.events.some(x=>x.command==='submit'));
});
test('timeout keeps hash and blocks replacements; recovery never broadcasts',async()=>{
 const f=setup();await ready(f);f.state.submitError=true;await f.ad.execute();assert.equal(f.ad.pending().hash,f.hash);
 const count=f.events.filter(x=>x.signed).length;
 await ready(f);await f.ad.execute();assert.equal(f.events.filter(x=>x.signed).length,count);
 f.state.result={state:'unresolved'};await f.ad.recover();assert.equal(f.ad.pending().hash,f.hash);
 f.state.result={state:'validated-success'};await f.ad.recover();assert.equal(f.ad.pending(),null);
 assert.equal(f.events.filter(x=>x.command==='submit').length,1);
});
test('validated failure is never reported as deleted',async()=>{
 const f=setup();await ready(f);f.state.result={state:'validated-failure',code:'tecHAS_OBLIGATIONS'};await f.ad.execute();
 assert(!f.events.includes('disconnect'));assert.match(f.elements.adStatus.textContent,/failed: tecHAS_OBLIGATIONS/);
});
test('other signing paths are blocked during deletion and while its hash is unresolved',async()=>{
 const f=setup();f.ad.busy=true;assert.throws(()=>f.ad.assertIdle('rSource'),/deletion/);
 f.ad.busy=false;f.ad.save({account:'rSource',hash:f.hash,proof:{}});
 assert.throws(()=>f.ad.assertIdle('rSource'),/deletion/);assert.doesNotThrow(()=>f.ad.assertIdle('rDest'));
 const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
 assert.equal((html.match(/AccountDelete.assertIdle\(/g)||[]).length,3);
 assert(html.includes("AccountDelete.open()"));assert(html.includes('src="/account-delete.js"'));
});
test('close/lock while preflight is pending prevents signing',async()=>{
 const f=setup();await ready(f);const original=f.client.request;
 f.client.request=async q=>{const r=await original(q);if(q.command==='account_objects')f.ctx.Lock.locked=true;return r;};
 await f.ad.execute();assert(!f.events.some(x=>x.signed));assert(!f.events.some(x=>x.command==='submit'));
});
