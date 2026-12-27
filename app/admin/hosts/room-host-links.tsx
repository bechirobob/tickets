'use client';

import { useState } from 'react';
import { operationsFetch } from '../../../lib/operations-client';
import type { RoomHostChoices } from '../../../lib/room-host-links';

const path = '/api/admin/room-host-links';

export default function RoomHostLinks() {
  const [choices,setChoices] = useState<RoomHostChoices>();
  const [selected,setSelected] = useState('');
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const pairs = [...(choices?.current ?? []), ...(choices?.available ?? [])];
  const pair = selected ? pairs[Number(selected)] : undefined;
  const linked = pair && 'linkId' in pair;

  async function refresh() {
    setSelected('');
    setChoices(undefined);
    setError('');
    setBusy(true);
    try {
      const response = await operationsFetch(path,{cache:'no-store',signal:AbortSignal.timeout(15000)});
      if(!response.ok) throw new Error();
      setChoices(await response.json());
    } catch {
      setError('Could not load Room links. Refresh to try again.');
    } finally { setBusy(false); }
  }

  async function save() {
    if (!pair || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await operationsFetch(path,{
        method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(15000),
        body:JSON.stringify({action:linked?'revoke':'link',pair,confirmed:true}),
      });
      if (!response.ok || (await response.json() as {saved?:boolean}).saved!==true) throw new Error();
      setNotice(linked?'Room link revoked.':'Room link saved.');
      await refresh();
    } catch {
      setSelected('');
      setChoices(undefined);
      setError('Could not confirm the change. Refresh and check the current links before trying again.');
      setBusy(false);
    }
  }

  return <details className="room-host-links" onToggle={e=>{
    if(e.currentTarget.open && !busy){ setNotice(''); void refresh(); }
  }}>
    <summary>Room Host links</summary>
    <p>Show an existing host’s public name and Host badge in ordinary chat at their assigned events. This grants no access and sends no email.</p>
    <button type="button" disabled={busy} onClick={()=>void refresh()}>Refresh links</button>
    {choices && <label>Organizer and verified public host
      <select disabled={busy} value={selected} onChange={e=>{setSelected(e.target.value);setNotice('');}}>
        <option value="">Select a pair to review</option>
        {pairs.map((item,index)=><option key={index} value={index}>
          {'linkId' in item?'Linked':'Available'} · {item.email || item.accountId} → {item.host} ({item.slug})
        </option>)}
      </select>
    </label>}
    {choices && pairs.length===0 && <p>No current links or eligible pairs.</p>}
    {pair && <section aria-label="Review Room identity">
      <dl>
        <div><dt>Organizer</dt><dd>{pair.account} · {pair.email}</dd><dd>{pair.accountId}</dd></div>
        <div><dt>Public host</dt><dd>{pair.host} · {pair.slug}</dd><dd>{pair.hostId}</dd></div>
      </dl>
      <p>{linked?'Revocation affects future messages. Existing event-specific badges may still apply.':'Confirm that this organizer represents this public host. A shared event alone does not prove identity.'}</p>
      <button type="button" disabled={busy} onClick={()=>void save()}>{linked?'Confirm revocation':'Confirm Room link'}</button>
      <button type="button" disabled={busy} onClick={()=>setSelected('')}>Cancel</button>
    </section>}
    <p role="status">{busy?'Checking Room links…':notice}</p>
    {error && <p role="alert">{error}</p>}
  </details>;
}
