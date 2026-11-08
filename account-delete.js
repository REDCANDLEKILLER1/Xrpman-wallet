/* AccountDelete: loaded-key only, explicit review, one broadcast, exact-hash recovery.
   No secrets are read from storage or sent to a server. */
'use strict';
const AccountDelete = {
  busy: false, review: null, session: null,
  key: 'xrpman.accountDelete.pending.v1',
  esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); },
  drops(x) {
    if (!/^\d+(?:\.\d{1,6})?$/.test(String(x))) throw Error('Invalid network reserve');
    const [a,b=''] = String(x).split('.'); return BigInt(a)*1000000n + BigInt(b.padEnd(6,'0'));
  },
  xrp(n) { const d=BigInt(n); return (d/1000000n)+'.'+(d%1000000n).toString().padStart(6,'0'); },
  tag(raw) {
    if (raw === '') return null;
    if (!/^\d+$/.test(raw) || BigInt(raw)>4294967295n) throw Error('Destination tag must be 0–4294967295');
    return Number(raw);
  },
  signer() {
    if (Lock.locked || Wallet.walletType !== 'local' || !LocalAdapter.wallet || LocalAdapter.addr !== Wallet.addr)
      throw Error('Unlock and load the source wallet seed first. Watch-only and Xaman sessions cannot use this tool.');
    return {addr:Wallet.addr, key:LocalAdapter.wallet};
  },
  checkSession(s) { const n=this.signer(); if(n.addr!==s.addr || n.key!==s.key) throw Error('Wallet changed. Open Delete Account again.'); },
  assertIdle(account) {
    const p=this.pending();
    if((this.busy && this.session && this.session.addr===account) || (p && p.account===account))
      throw Error('Account deletion is in progress or unresolved. Check Delete Account before signing another transaction.');
  },
  pending() {
    const raw=localStorage.getItem(this.key); if(!raw) return null;
    const p=JSON.parse(raw);
    if(!p || !/^[A-Fa-f0-9]{64}$/.test(p.hash) || !p.proof || !p.account) throw Error('Deletion recovery record needs review; signing is blocked.');
    return p;
  },
  save(p) {
    localStorage.setItem(this.key,JSON.stringify(p));
    if(localStorage.getItem(this.key)!==JSON.stringify(p)) throw Error('Could not save transaction recovery record. Nothing submitted.');
  },
  choices() {
    const m=new Map();
    for(const w of [...Lock.vault(),...Contacts.all()]) {
      if(w.addr && w.addr!==Wallet.addr && xrpl.isValidClassicAddress(w.addr))
        m.set(w.addr,{addr:w.addr,name:w.name || w.label || w.addr,tag:w.tag});
    }
    return [...m.values()];
  },
  open() {
    if(this.busy) return;
    try {
      if(Lock.locked) throw Error('Unlock the app first.');
      this.review=null;
      const p=this.pending();
      if(p) { this.showPending(p); return; }
      this.session=this.signer();
      const choices=this.choices(); this.destinations=choices;
      $('overlayRoot').innerHTML=`<div class="overlay"><div class="sheet">
        <button class="closex" onclick="AccountDelete.close()">✕</button>
        <h2>DELETE ACCOUNT</h2>
        <p class="note">Delete this XRPL account and send its remaining XRP, minus the network deletion fee, to another funded wallet. This removes the account from the ledger; it does not erase its history. The address can be funded again later.</p>
        <p class="note">Source: <b style="word-break:break-all">${this.esc(this.session.addr)}</b></p>
        <label for="adSaved">Destination wallet</label>
        <select id="adSaved" class="input" onchange="AccountDelete.pick(this.value)"><option value="">Paste another wallet address</option>${choices.map((w,i)=>`<option value="${i}">${this.esc(w.name)} · ${this.esc(w.addr)}</option>`).join('')}</select>
        <label for="adDestination">Destination classic address (r…)</label>
        <input id="adDestination" class="input" autocomplete="off" spellcheck="false" placeholder="r…">
        <label for="adTag">Destination tag (optional)</label>
        <input id="adTag" class="input" inputmode="numeric" autocomplete="off" placeholder="Optional">
        <p class="note" style="color:var(--yellow)">Use a wallet you control. An exchange may not credit AccountDelete transfers, even with a tag. Move tokens/NFTs and clear obligations first. A lost written seed is OK only while this app still has the signing key loaded.</p>
        <p id="adStatus" class="note" role="status" style="white-space:pre-wrap;word-break:break-word"></p>
        <button class="btn btn-neon" id="adCheck" onclick="AccountDelete.prepare()">Check eligibility &amp; review</button>
        <button class="btn btn-ghost" onclick="AccountDelete.close()">Cancel</button>
      </div></div>`;
    } catch(e) { toast(e.message,'err',7000); }
  },
  pick(value) {
    const w=value===''?null:this.destinations[Number(value)];
    $('adDestination').value=w?w.addr:''; $('adTag').value=w && w.tag!=null?String(w.tag):'';
  },
  close() { if(this.busy) return; this.review=null; this.session=null; Confirm.close(); },
  async snapshot(client,s,dest,tag) {
    this.checkSession(s);
    if(!xrpl.isValidClassicAddress(dest) || dest===s.addr || /^rrrrrrrrrrrrrrrrrrrr/.test(dest)) throw Error('Choose a valid, different destination wallet.');
    const info=(await client.request({command:'server_info'})).result.info;
    const vl=info.validated_ledger;
    if(!vl || !/^[A-Fa-f0-9]{64}$/.test(vl.hash) || !Number.isSafeInteger(vl.seq) || !Number.isFinite(vl.age) || vl.age>30 ||
       ![0,1].includes(info.network_id) || !Number.isFinite(info.load_factor) || info.load_factor<1 || info.load_factor>1)
      throw Error('Network is busy or its validated state/network could not be verified. Try later.');
    const fee=this.drops(vl.reserve_inc_xrp);
    if(fee<=0n) throw Error('Network deletion fee unavailable');
    const pinned=async q=>{
      const r=(await client.request({...q,ledger_hash:vl.hash})).result;
      if(r.validated!==true || r.ledger_hash!==vl.hash) throw Error('Ledger snapshot mismatch. Try again.');
      return r;
    };
    const src=(await pinned({command:'account_info',account:s.addr})).account_data;
    const dst=(await pinned({command:'account_info',account:dest})).account_data;
    if(src.Account!==s.addr || dst.Account!==dest) throw Error('Account response mismatch');
    if(!Number.isSafeInteger(src.Flags) || !Number.isSafeInteger(dst.Flags)) throw Error('Account flags unavailable.');
    if(src.Flags & 0x00100000) throw Error('Master key is disabled. This tool requires the loaded master key.');
    if(dst.Flags & 0x01000000) throw Error('Destination requires deposit authorization. Choose another wallet.');
    if(dst.Flags & 0x00080000) throw Error('Destination discourages XRP deposits. Choose another wallet.');
    if((dst.Flags & 0x00020000) && tag===null) throw Error('This destination requires a destination tag.');
    if(src.Sponsor && src.Sponsor!==dest) throw Error('Sponsored accounts must return XRP to their sponsor.');
    if(src.SponsoringOwnerCount || src.SponsoringAccountCount) throw Error('Remove reserve sponsorships before deletion.');
    if(!Number.isSafeInteger(src.Sequence) || src.Sequence+256>=vl.seq) throw Error('Account is too new or its sequence is too recent. Wait at least 257 ledgers after its sequence.');
    const minted=Number(src.MintedNFTokens || 0), burned=Number(src.BurnedNFTokens || 0);
    if(minted!==burned) throw Error('NFTs issued by this account still exist. They must all be burned before deletion.');
    if(minted && (!Number.isSafeInteger(src.FirstNFTokenSequence) || src.FirstNFTokenSequence+minted+256>=vl.seq))
      throw Error('NFT mint sequence is too recent or unavailable. Cannot safely delete yet.');
    // Conservative: require an entirely empty owner directory. Never silently cancel assets or offers.
    const objects=await pinned({command:'account_objects',account:s.addr,limit:400});
    if(!Array.isArray(objects.account_objects)) throw Error('Account obligations could not be checked.');
    if(objects.marker || objects.account_objects.length || Number(src.OwnerCount)!==0) {
      const types=[...new Set(objects.account_objects.map(o=>o.LedgerEntryType))].join(', ');
      throw Error('Clear account objects before deleting: '+(types || 'remaining owned objects')+'. Tokens, NFTs, trustlines, offers and Tickets are not removed automatically by this tool.');
    }
    if(!/^\d+$/.test(src.Balance) || BigInt(src.Balance)<=fee) throw Error('Balance must exceed the deletion fee.');
    this.checkSession(s);
    return {account:s.addr,destination:dest,tag,fee:fee.toString(),balance:src.Balance,
      receive:(BigInt(src.Balance)-fee).toString(),sequence:src.Sequence,ledger:vl.seq,network:info.network_id};
  },
  same(a,b) { return ['account','destination','tag','fee','balance','sequence','network'].every(k=>a[k]===b[k]); },
  status(msg) { const el=$('adStatus'); if(el) el.textContent=msg; },
  async prepare() {
    if(this.busy) return;
    this.busy=true;
    const button=$('adCheck'); if(button) button.disabled=true;
    try {
      if(this.pending()) throw Error('A deletion hash is unresolved. Reopen this tool to check it.');
      if(XRPL.isTxCritical()) throw Error('Another transaction is active. Wait for its result before deleting.');
      const s=this.session; this.checkSession(s);
      const dest=$('adDestination').value.trim(), tag=this.tag($('adTag').value.trim());
      this.status('Checking funded destination, fee and account obligations…');
      const r=await TXPL.exclusive('account-delete-review',c=>this.snapshot(c,s,dest,tag));
      if(!$('adCheck')) return;
      this.review=r;
      $('overlayRoot').innerHTML=`<div class="overlay"><div class="sheet">
        <button class="closex" onclick="AccountDelete.close()">✕</button><h2>REVIEW ACCOUNT DELETION</h2>
        <div class="note" style="word-break:break-all">Network: <b>${r.network===0?'MAINNET':'TESTNET'}</b><br>Delete source: <b>${this.esc(r.account)}</b><br>Send remaining XRP to: <b>${this.esc(r.destination)}</b><br>Destination tag: ${r.tag===null?'None':r.tag}<br>Balance: ${this.xrp(r.balance)} XRP<br>Network fee burned: <b>${this.xrp(r.fee)} XRP</b><br>Estimated XRP received: <b>${this.xrp(r.receive)} XRP</b></div>
        <p class="note" style="color:var(--yellow)">This signs and submits immediately when you confirm. Deletion removes this account and its settings from the ledger. A failed validated deletion can still charge the full fee. Funding the address again can recreate it.</p>
        <label><input id="adOwn" type="checkbox"> I control the destination and have verified its address and tag.</label>
        <label for="adWords">Type DELETE to confirm</label><input class="input" id="adWords" autocomplete="off" placeholder="DELETE">
        <p id="adStatus" class="note" role="status" style="white-space:pre-wrap;word-break:break-all"></p>
        <button id="adGo" class="btn btn-ghost" style="color:var(--red);margin-top:12px" onclick="AccountDelete.execute()">Delete account &amp; send remaining XRP</button>
        <button class="btn btn-neon" onclick="AccountDelete.close()">Cancel</button>
      </div></div>`;
    } catch(e) { this.status(e.message); }
    finally { this.busy=false; if(button) button.disabled=false; }
  },
  async execute() {
    if(this.busy || !this.review) return;
    if(!$('adOwn').checked || $('adWords').value!=='DELETE') { this.status('Check the destination acknowledgment and type DELETE.'); return; }
    this.busy=true; $('adGo').disabled=true;
    const reviewed=this.review, s=this.session; this.review=null;
    let record=null;
    XRPL.enterTxCritical('AccountDelete');
    try {
      if(this.pending()) throw Error('Previous deletion is unresolved. Check its hash before trying again.');
      this.checkSession(s);
      await TXPL.exclusive('account-delete',async client=>{
        const fresh=await this.snapshot(client,s,reviewed.destination,reviewed.tag);
        if(!this.same(reviewed,fresh)) throw Error('Account, balance or network fee changed. Close and review again.');
        // Closing/replacing the confirmation during a request cancels before signing.
        if(!$('adGo') || !$('adOwn').checked || $('adWords').value!=='DELETE') throw Error('Confirmation closed. Nothing signed.');
        this.checkSession(s);
        const tx={TransactionType:'AccountDelete',Account:fresh.account,Destination:fresh.destination,
          Sequence:fresh.sequence,Fee:fresh.fee,LastLedgerSequence:fresh.ledger+20};
        if(fresh.tag!==null) tx.DestinationTag=fresh.tag;
        const signed=s.key.sign(tx);
        record={account:fresh.account,destination:fresh.destination,hash:signed.hash,
          proof:{account:fresh.account,sequence:tx.Sequence,firstLedger:fresh.ledger,lastLedgerSequence:tx.LastLedgerSequence}};
        // Persist exact hash BEFORE broadcasting; never auto-resign or resubmit on timeout/reload.
        this.save(record);
        this.status('Submitted hash: '+record.hash+'\nWaiting for validated result…');
        await client.request({command:'submit',tx_blob:signed.tx_blob,fail_hard:true});
      });
      await this.resolve(record);
    } catch(e) {
      this.status(e.message+(record?'\nExact hash: '+record.hash+'\nOutcome is unverified. Reopen Delete Account to check; do not submit a replacement.':'\nNothing submitted. Close and review again.'));
    } finally { this.busy=false; XRPL.exitTxCritical('AccountDelete'); }
  },
  showPending(p) {
    $('overlayRoot').innerHTML=`<div class="overlay"><div class="sheet"><button class="closex" onclick="AccountDelete.close()">✕</button><h2>CHECK DELETION RESULT</h2><p class="note" style="word-break:break-all">Source: ${this.esc(p.account)}<br>Exact hash: ${this.esc(p.hash)}</p><p id="adStatus" class="note" role="status" style="white-space:pre-wrap;word-break:break-all">A signed deletion has an unresolved outcome. Replacement is blocked.</p><button class="btn btn-neon" id="adRecover" onclick="AccountDelete.recover()">Check exact transaction hash</button><button class="btn btn-ghost" onclick="AccountDelete.close()">Close</button></div></div>`;
  },
  async recover() {
    if(this.busy) return; this.busy=true;
    try { const p=this.pending(); if(p) await this.resolve(p); }
    catch(e) { this.status(e.message); }
    finally { this.busy=false; }
  },
  async resolve(p) {
    const r=await TXPL.resolveHash(p.hash,p.proof.lastLedgerSequence,{...p.proof,polls:8,delay:1500});
    if(r.state==='validated-success') {
      localStorage.removeItem(this.key);
      if(Wallet.addr===p.account) await Wallet.disconnect();
      this.status('Account deleted — validated tesSUCCESS. Remaining XRP sent to '+p.destination+'.\nTransaction: '+p.hash+'\nThe saved wallet entry has been kept; deleting the account does not erase your backup.');
    } else if(r.state==='validated-failure' || r.state==='expired') {
      localStorage.removeItem(this.key);
      this.status(r.state==='expired'?'Deletion expired without validation. Close and review again.':'Deletion failed: '+r.code+'. The network fee may have been charged. Close and review again.');
    } else { this.status('Deletion outcome remains unverified. Replacement is blocked.\nHash: '+p.hash+'\nClose and reopen this tool to check again.'); }
  }
};
