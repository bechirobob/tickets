'use client';
import { RecordDialog } from '@/components/workspace/record-dialog';
import { isTablePackage } from '@/lib/ticket-tiers';
import { useState } from 'react';
import { Message, money, useMutation, apiUrl, type Tier } from './suite-shared';

const availabilityLabels: Record<string, string> = { available: 'Available', sold_out: 'Sold out', hidden: 'Hidden' };
type TierDraft = { name: string; code: string; isTable: boolean; roomBadge: Tier['roomBadge'] };

function draftTier(tier?: Tier) {
  return {
    tier,
    draft: { name: tier?.name ?? '', code: tier?.code ?? '', isTable: tier?.isTable === true, roomBadge: tier?.roomBadge ?? null },
  };
}

export default function TicketEditor({ event, tiers, onSaved }: { event: string; tiers?: Tier[]; onSaved: () => void }) {
  const [editing, setEditing] = useState<ReturnType<typeof draftTier> | null>(null), mutation = useMutation(), [reloading,setReloading] = useState(false), [reloadVersion,setReloadVersion] = useState(0);
  const tier = editing?.tier;
  const draft = editing?.draft;
  const inferredTable = draft && isTablePackage(draft.code, draft.name);
  const isTable = draft ? isTablePackage(draft.code, draft.name, draft.isTable) : false;

  function updateDraft(patch: Partial<TierDraft>) {
    setEditing(current => current ? { ...current, draft: { ...current.draft, ...patch } } : current);
  }

  return <>
    <div className="suite-rows">{tiers?.map(t => <article key={t.id}><div><b>{t.name}</b><p>{money(t.priceMinor)} · {t.admissionsPerUnit} admissions per package · {availabilityLabels[t.status] ?? t.status}</p><small>{t.allocated} / {t.capacity} allocated · {Math.max(0,t.capacity-t.allocated)} unallocated</small></div><button disabled={mutation.busy} onClick={() => { setEditing(draftTier(t)); mutation.setMessage(''); }}>Edit <span className="sr-only">{t.name}</span></button></article>)}</div>
    {tiers ? <div className="suite-actions"><button disabled={mutation.busy || tiers.length >= 12} onClick={() => { setEditing(draftTier()); mutation.setMessage(''); }}>Add ticket grade</button><button disabled={mutation.busy} onClick={onSaved}>Refresh allocations</button></div> : null}
    {draft ? <RecordDialog label="Edit ticket grade" onClose={()=>{if(!mutation.busy&&!reloading)setEditing(null);}}><form className="suite-detail" aria-label="Edit ticket grade" key={tier ? `${tier.id}:${tier.updatedAt}:${reloadVersion}` : 'new'} onSubmit={async e => {
      e.preventDefault(); const form = new FormData(e.currentTarget);
      if (tier?.hasHistory && isTable !== isTablePackage(tier.code, tier.name, tier.isTable)) {
        mutation.setMessage('Add a new grade to change the package type.');
        return;
      }
      const saved = await mutation.mutate({
        action: 'ticket_save', eventSlug: event, id: tier?.id, updatedAt: tier?.updatedAt,
        code: form.get('code'), name: draft.name, description: form.get('description'),
        priceMinor: Math.round(Number(form.get('price')) * 100), capacity: Number(form.get('capacity')),
        admissionsPerUnit: tier?.hasHistory ? tier.admissionsPerUnit : Number(form.get('admissions')),
        maxUnitsPerOrder: Number(form.get('limit')), status: form.get('status'),
        isTable, roomBadge: isTable ? 'VIP' : draft.roomBadge,
      });
      if (saved) { setEditing(null); onSaved(); }
    }}>
      <header><div><h3>{tier ? `Edit ${tier.name}` : 'Add ticket grade'}</h3><p className="suite-note">Prices apply to new bookings. Issued passes and active checkout totals stay unchanged.</p></div></header>
      <div className="suite-form-grid">
        <label>Ticket grade / name<input name="name" value={draft.name} onChange={e => updateDraft({ name: e.target.value })} maxLength={80} required/></label>
        {!tier ? <label>Code<input name="code" value={draft.code} onChange={e => updateDraft({ code: e.target.value })} maxLength={40} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="early-bird" required/><small>A permanent code for this grade.</small></label> : null}
        <label>Price per package (GH₵)<input name="price" type="number" min={0} max={1000000} step="0.01" defaultValue={tier ? tier.priceMinor / 100 : ''} required/></label>
        <label>Total admission allocation<input name="capacity" type="number" min={Math.max(tier?.allocated ?? 0,tier?.admissionsPerUnit ?? 1)} max={100000} defaultValue={tier?.capacity} required/><small>{tier?.allocated ?? 0} issued or held. This is the total limit, including these admissions.</small></label>
        <label>Admissions per package<input name="admissions" type="number" min={1} max={20} defaultValue={tier?.admissionsPerUnit ?? 1} disabled={Boolean(tier?.hasHistory)} required/></label>
        <label>Packages per order<input name="limit" type="number" min={1} max={20} defaultValue={tier?.maxUnitsPerOrder ?? 10} required/></label>
        <label>Availability<select name="status" defaultValue={tier?.status ?? 'available'}>{Object.entries(availabilityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>Package type<select value={isTable ? 'table' : 'admission'} disabled={Boolean(tier?.hasHistory || inferredTable)} onChange={e => updateDraft({ isTable: e.target.value === 'table' })}><option value="admission">Admission</option><option value="table">Table</option></select>{inferredTable ? <small>Recognized as a table by its name or code.</small> : null}</label>
        <label>Room grade<select name="badge" value={isTable ? 'VIP' : draft.roomBadge ?? ''} disabled={isTable || Boolean(tier?.hasHistory)} onChange={e => updateDraft({ roomBadge: e.target.value === 'VIP' ? 'VIP' : null })}><option value="">Standard</option><option value="VIP">VIP badge & concierge</option></select>{isTable ? <small>Table packages include VIP.</small> : null}</label>
      </div>
      <label>Description<input name="description" defaultValue={tier?.description} maxLength={240} required/></label>
      {tier?.hasHistory ? <p className="suite-note">This grade has booking history. To change package type, size or Room access, add a new grade and mark this one Sold out.</p> : null}
      <div className="suite-actions"><button disabled={mutation.busy || reloading}>{mutation.busy ? 'Saving…' : 'Save ticket grade'}</button><button type="button" disabled={mutation.busy || reloading} onClick={() => setEditing(null)}>Cancel</button>{tier ? <button type="button" disabled={mutation.busy || reloading} onClick={async()=>{
        setReloading(true);
        try { const response=await fetch(apiUrl('tickets',event),{cache:'no-store'});const data=await response.json() as {tiers?:Tier[];error?:string};if(!response.ok)throw new Error(data.error??'Could not reload.');const saved=data.tiers?.find(x=>x.id===tier.id);if(!saved)throw new Error('This grade is no longer available.');setEditing(draftTier(saved));setReloadVersion(value=>value+1);onSaved();mutation.setMessage('Loaded the latest saved values.'); }
        catch(error){mutation.setMessage(error instanceof Error?error.message:'Could not reload. Your draft is still here.');}finally{setReloading(false);}
      }}>{reloading?'Reloading…':'Reload saved grade'}</button> : null}</div>
    <Message>{mutation.message}</Message></form></RecordDialog> : null}
    {!editing?<Message>{mutation.message}</Message>:null}
  </>;
}
