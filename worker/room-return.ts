import { intact, type HostRange } from '../lib/room-mentions';
import { requireTransfer } from './handover-control';

export type RoomReturn = {
  tables: Record<string, Record<string, SqlStorageValue>[]>;
  sequences: { name: string; seq: number }[];
  alarm: number | null;
};
const baseNames = ['room_config', 'messages', 'reactions'];
const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';

// The target remains frozen throughout the externally visible operation.
// All row replacement and the sequence high-water mark commit atomically.
export function restoreFrozenRoom(storage: DurableObjectStorage, transferId: string, snapshot: RoomReturn): void {
  requireTransfer(transferId);
  const names = snapshot?.tables?.room_host_posts ? [...baseNames, 'room_host_posts'] : baseNames;
  const hasReceipts=storage.sql.exec<{name:string}>("SELECT name FROM sqlite_master WHERE type='table' AND name='room_host_posts'").toArray().length;
  if(!snapshot?.tables?.room_host_posts && hasReceipts && storage.sql.exec<{n:number}>('SELECT COUNT(*) AS n FROM room_host_posts').one().n) throw new Error('Legacy Room return cannot discard host receipts.');
  if (!snapshot || !snapshot.tables || Object.keys(snapshot.tables).sort().join(',') !== [...names].sort().join(',') || !Array.isArray(snapshot.sequences)) throw new Error('Invalid Room return.');
  if (snapshot.alarm !== null && (!Number.isSafeInteger(snapshot.alarm) || snapshot.alarm < 0)) throw new Error('Invalid Room alarm.');
  if (snapshot.sequences.length > 1 || snapshot.sequences.some(row => row.name !== 'messages' || !Number.isSafeInteger(row.seq) || row.seq < 0)) throw new Error('Invalid sequence state.');
  let addRanges = false;
  let legacyMessages = false;
  for (const name of names) {
    const rows = snapshot.tables[name];
    if (!Array.isArray(rows) || rows.length > 10000) throw new Error('Room return requires pagination.');
    const columns = storage.sql.exec<{ name: string }>(`PRAGMA table_info(${quote(name)})`).toArray().map(row => row.name).sort();
    // Validate exactly one uniform source layout. Only the nullable display
    // metadata may differ. Do not alter a frozen target until ownership,
    // sequence and receipt checks succeed within the restore transaction.
    if (name === 'messages' && rows.length && rows[0]) {
      const incoming = Object.hasOwn(rows[0],'mention_ranges');
      addRanges = incoming && !columns.includes('mention_ranges');
      legacyMessages = !incoming && columns.includes('mention_ranges');
      if (addRanges) columns.push('mention_ranges');
      if (legacyMessages) columns.splice(columns.indexOf('mention_ranges'),1);
      columns.sort();
    }
    for (const row of rows) {
      if (name === 'messages' && row?.mention_ranges != null) {
        if (typeof row.mention_ranges !== 'string' || row.mention_ranges.length > 2048 || typeof row.content !== 'string')
          throw new Error('Invalid Room mention ranges.');
        const ranges = JSON.parse(row.mention_ranges) as HostRange[];
        const text = row.content;
        if (!Array.isArray(ranges) || ranges.length > 8 || ranges.some((r,i)=> !r || typeof r.slug !== 'string'
          || Object.keys(r).sort().join(',') !== 'slug,start' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(r.slug)
          || !intact(text,r) || (i>0 && r.start<=ranges[i-1].start))) throw new Error('Invalid Room mention ranges.');
      }
      if (!row || Object.keys(row).sort().join(',') !== columns.join(',') || Object.values(row).some(value => value !== null && typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value)))) throw new Error('Room return schema mismatch.');
    }
  }
  const maximum = Math.max(0, ...snapshot.tables.messages.map(row => Number(row.sequence)));
  if ((snapshot.sequences[0]?.seq ?? 0) < maximum) throw new Error('Room sequence would move backwards.');
  storage.transactionSync(() => {
    const state = storage.sql.exec<{ frozen: number; transfer_id: string }>('SELECT frozen,transfer_id FROM _bct_handover_state WHERE id=1').one();
    if (state.frozen !== 1 || state.transfer_id !== transferId) throw new Error('Room return requires its own frozen target.');
    // Receipt identity is monotonic across a return, including empty snapshots.
    // Completion may change when the destination has a pending cancellation.
    if (hasReceipts) {
      const incoming = snapshot.tables.room_host_posts ?? [];
      for (const receipt of storage.sql.exec<Record<string, SqlStorageValue>>('SELECT * FROM room_host_posts').toArray()) {
        const preserved = incoming.find(row => row.host_account_id === receipt.host_account_id);
        if (!preserved || ['host_account_id', 'message_id', 'sender_attendee_id', 'created_at'].some(key => preserved[key] !== receipt[key])) {
          throw new Error('Room return cannot discard or replace host receipts.');
        }
      }
    }
    if (addRanges) storage.sql.exec('ALTER TABLE messages ADD COLUMN mention_ranges TEXT');
    storage.sql.exec('UPDATE _bct_handover_state SET frozen=0 WHERE id=1');
    for (const name of [...names].reverse()) storage.sql.exec(`DELETE FROM ${quote(name)}`);
    for (const name of names) {
      const columns = storage.sql.exec<{ name: string }>(`PRAGMA table_info(${quote(name)})`).toArray().map(row => row.name);
      for (const row of snapshot.tables[name]) storage.sql.exec(`INSERT INTO ${quote(name)} (${columns.map(quote).join(',')}) VALUES (${columns.map(() => '?').join(',')})`, ...columns.map(column => legacyMessages && name === "messages" && column === "mention_ranges" ? null : row[column]));
    }
    storage.sql.exec("DELETE FROM sqlite_sequence WHERE name='messages'");
    for (const row of snapshot.sequences) storage.sql.exec('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)', row.name, row.seq);
    storage.sql.exec('UPDATE _bct_handover_state SET frozen=1 WHERE id=1');
  });
}
