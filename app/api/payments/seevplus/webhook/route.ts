import { limitRequestBody } from '../../../../../lib/request-body';
import { recoverSeevPayment, seevEnvironment, validSeevSignature } from "../../../../../lib/seevplus";

const eventIdPattern = /^[A-Za-z0-9._:-]{1,200}$/u;

function completionTime(value: unknown, createdAt: string | null, receivedAt: number) {
  if (typeof value !== 'string' || !createdAt) return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3})0*)?Z$/u.exec(value);
  if (!match || match[0] !== value) return null;
  const canonical = `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z`;
  const ms = Date.parse(canonical);
  // Date.parse can roll an invalid calendar date into the following month.
  return ms >= 0 && ms >= Date.parse(createdAt) && ms <= receivedAt && new Date(ms).toISOString() === canonical ? ms : null;
}

export async function POST(request: Request) {
  const bounded = await limitRequestBody(request, 65536);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  const { env } = await import("cloudflare:workers");
  if (!env.SEEV_WEBHOOK_SECRET || !seevEnvironment(env)) return new Response("Unavailable", { status: 503 });
  const raw = await request.text();
  if (raw.length > 65_536) return new Response("Payload too large", { status: 413 });
  const receivedAt = Date.now();
  if (!(await validSeevSignature(raw, request.headers, env.SEEV_WEBHOOK_SECRET, receivedAt))) return new Response("Invalid signature", { status: 401 });

  const headerEventId = request.headers.get("x-seev-event-id") ?? "";
  const headerEventType = request.headers.get("x-seev-event-type") ?? "";
  if (headerEventId && !eventIdPattern.test(headerEventId)) return new Response("Invalid event id", { status: 400 });

  let payload: { id?: unknown; event?: string; env?: string; data?: { transaction?: { reference?: string; env?: string; updatedAt?: unknown; status?: string } } };
  try { payload = JSON.parse(raw); } catch { return new Response("Invalid payload", { status: 400 }); }
  if (!payload || typeof payload !== "object" || !payload.data?.transaction) return new Response("Invalid payload", { status: 400 });
  if (headerEventType && headerEventType !== payload.event) return new Response("Event type mismatch", { status: 400 });
  const eventId = payload.id;
  if (eventId !== undefined && (typeof eventId !== 'string' || !eventIdPattern.test(eventId) || eventId.startsWith('sha256:'))) {
    return new Response("Invalid event id", { status: 400 });
  }
  if (eventId && headerEventId && headerEventId !== eventId) return new Response("Event id mismatch", { status: 400 });

  const tx = payload.data.transaction;
  if (payload.env !== seevEnvironment(env) || tx.env !== payload.env) return new Response("Wrong environment", { status: 400 });
  if (!["payment.succeeded", "payment.failed"].includes(payload.event ?? "")) return new Response("OK");
  if (typeof tx.reference !== "string" || !/^PAY-[A-Za-z0-9-]{1,160}$/u.test(tx.reference)) return new Response("Invalid reference", { status: 400 });
  const order = await env.DB.prepare(`SELECT reference FROM orders WHERE payment_provider = 'seevplus' AND provider_reference = ? AND payment_environment = ?`)
    .bind(tx.reference, payload.env).first<{ reference: string }>();
  const installment = !order ? await env.DB.prepare(`SELECT c.id,c.state,s.created_at AS createdAt,
    CASE WHEN json_valid(p.settlement_snapshot_json) THEN json_extract(p.settlement_snapshot_json,'$.tableBalanceDueAt') END AS balanceDueAt
    FROM installment_charges c JOIN installment_plans p ON p.order_id=c.order_id
    LEFT JOIN installment_checkout_sessions s ON s.charge_id=c.id
    WHERE c.provider_reference=? AND p.environment=?`).bind(tx.reference,payload.env)
    .first<{id:string;state:string;createdAt:string|null;balanceDueAt:string|null}>() : null;
  if (!order && !installment) return new Response("OK");

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  // The delivery header is not HMAC-covered. Legacy bodies without a signed ID
  // dedupe by their signed bytes, never by the unsigned header.
  const replayKey = eventId ? `seevplus:${eventId}` : `seevplus:sha256:${hash}`;
  const reference = order?.reference ?? installment!.id;
  const eventType = `seevplus.${payload.event}`;
  const completedAt = installment?.balanceDueAt && payload.event === 'payment.succeeded' && tx.status === 'completed'
    ? completionTime(tx.updatedAt, installment.createdAt, receivedAt) : null;

  try {
    const statements = [
      // Adopt an exact legacy replay previously logged under an unsigned key.
      // OR IGNORE prevents it from replacing an occupied canonical key.
      env.DB.prepare(`UPDATE OR IGNORE payment_events SET id=? WHERE payload_hash=? AND reference=? AND event_type=? AND id LIKE 'seevplus:%' AND id<>?`)
        .bind(replayKey, hash, reference, eventType, replayKey),
      env.DB.prepare(`INSERT OR IGNORE INTO payment_events (id,event_type,reference,received_at,payload_hash) VALUES (?,?,?,?,?)`)
        .bind(replayKey, eventType, reference, new Date(receivedAt).toISOString(), hash),
    ];
    const accepted = 'SELECT 1 FROM payment_events WHERE id=? AND payload_hash=? AND reference=? AND event_type=?';
    if (installment && completedAt !== null) {
      // The replay claim and proof are committed together before any API lookup
      // or lease check. A different accepted time poisons automatic settlement.
      statements.push(env.DB.prepare(`INSERT INTO seev_table_completion_proofs(charge_id,provider_reference,completed_at_ms)
        SELECT id,provider_reference,? FROM installment_charges
        WHERE id=? AND provider_reference=? AND state IN ('pending','review') AND EXISTS(${accepted})
        ON CONFLICT(charge_id) DO UPDATE SET conflicted=1
        WHERE seev_table_completion_proofs.provider_reference=excluded.provider_reference
          AND seev_table_completion_proofs.completed_at_ms<>excluded.completed_at_ms
          AND seev_table_completion_proofs.conflicted=0`)
        .bind(completedAt, installment.id, tx.reference, replayKey, hash, reference, eventType));
      // Reusing a signed ID never admits the new body. If it nevertheless
      // presents a different authenticated time for the very same charge,
      // retain the original proof but do not grant access on disputed timing.
      statements.push(env.DB.prepare(`UPDATE seev_table_completion_proofs SET conflicted=1
        WHERE charge_id=? AND provider_reference=? AND completed_at_ms<>? AND conflicted=0
          AND EXISTS(SELECT 1 FROM installment_charges WHERE id=? AND state IN ('pending','review'))
          AND EXISTS(SELECT 1 FROM payment_events WHERE id=? AND reference=? AND event_type=? AND payload_hash<>?)`)
        .bind(installment.id, tx.reference, completedAt, installment.id, replayKey, reference, eventType, hash));
    }
    statements.push(env.DB.prepare(accepted).bind(replayKey, hash, reference, eventType));
    const [,recorded,...proofAndClaim] = await env.DB.batch(statements);
    if (!proofAndClaim.at(-1)?.results.length) return new Response("Conflicting event payload", { status: 409 });
    if (!recorded.meta.changes && (completedAt === null || installment?.state === 'confirmed')) return new Response("OK");

    // Re-read current status from Seev. A replay or out-of-order failure cannot
    // override a newer successful payment, and webhook major units are never
    // mistaken for the API's minor units.
    if (installment) {
      const { recoverInstallmentPayment } = await import('../../../../../lib/seev-installments');
      const result = await recoverInstallmentPayment(env, installment.id);
      // Another reconciler already holds the lease; the committed proof is
      // available to it and to cron, so a busy lease is not a failed delivery.
      if (completedAt !== null && result.result === "pending" && !('leaseHeld' in result)) {
        return new Response("Verification temporarily unavailable", { status: 503 });
      }
    } else await recoverSeevPayment(env, order!.reference, new URL(request.url).origin);
    return new Response("OK");
  } catch {
    // The five-minute recovery task also checks this recorded order.
    return new Response("Verification temporarily unavailable", { status: 503 });
  }
}
