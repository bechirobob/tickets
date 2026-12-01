import { limitRequestBody } from '../../../../../lib/request-body';
import { recoverSeevPayment, seevEnvironment, validSeevSignature } from "../../../../../lib/seevplus";

export async function POST(request: Request) {
  const bounded = await limitRequestBody(request, 65536);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  const { env } = await import("cloudflare:workers");
  if (!env.SEEV_WEBHOOK_SECRET || !seevEnvironment(env)) return new Response("Unavailable", { status: 503 });
  const raw = await request.text();
  if (raw.length > 65_536) return new Response("Payload too large", { status: 413 });
  if (!(await validSeevSignature(raw, request.headers, env.SEEV_WEBHOOK_SECRET))) return new Response("Invalid signature", { status: 401 });

  const eventId = request.headers.get("x-seev-event-id") ?? "";
  const headerEventType = request.headers.get("x-seev-event-type") ?? "";
  if (eventId && !/^[A-Za-z0-9._:-]{1,200}$/u.test(eventId)) return new Response("Invalid event id", { status: 400 });

  let payload: { event?: string; env?: string; data?: { transaction?: { reference?: string; env?: string; updatedAt?: string; status?: string } } };
  try { payload = JSON.parse(raw); } catch { return new Response("Invalid payload", { status: 400 }); }
  if (!payload || typeof payload !== "object" || !payload.data?.transaction) return new Response("Invalid payload", { status: 400 });
  if (headerEventType && headerEventType !== payload.event) return new Response("Event type mismatch", { status: 400 });

  const tx = payload.data.transaction;
  if (payload.env !== seevEnvironment(env) || tx.env !== payload.env) return new Response("Wrong environment", { status: 400 });
  if (!["payment.succeeded", "payment.failed"].includes(payload.event ?? "")) return new Response("OK");
  if (typeof tx.reference !== "string" || !/^PAY-[A-Za-z0-9-]{1,160}$/u.test(tx.reference)) return new Response("Invalid reference", { status: 400 });
  const order = await env.DB.prepare(`SELECT reference FROM orders WHERE payment_provider = 'seevplus' AND provider_reference = ? AND payment_environment = ?`)
    .bind(tx.reference, payload.env).first<{ reference: string }>();
  const installment = !order ? await env.DB.prepare(`SELECT c.id,c.state,
    CASE WHEN json_valid(p.settlement_snapshot_json) THEN json_extract(p.settlement_snapshot_json,'$.tableBalanceDueAt') END AS balanceDueAt
    FROM installment_charges c JOIN installment_plans p ON p.order_id=c.order_id
    WHERE c.provider_reference=? AND p.environment=?`).bind(tx.reference,payload.env)
    .first<{id:string;state:string;balanceDueAt:string|null}>() : null;
  if (!order && !installment) return new Response("OK");

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const replayKey = eventId ? `seevplus:${eventId}` : `seevplus:sha256:${hash}`;
  const recorded = await env.DB.prepare(`INSERT OR IGNORE INTO payment_events (id, event_type, reference, received_at, payload_hash) VALUES (?, ?, ?, ?, ?)`)
    .bind(replayKey, `seevplus.${payload.event}`, order?.reference ?? installment!.id, new Date().toISOString(), hash).run();
  const updatedAt = tx.updatedAt;
  const isCompletion = payload.event === "payment.succeeded" && tx.status === "completed";
  const timestamp = typeof updatedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/u.test(updatedAt)
    ? Date.parse(updatedAt) : NaN;
  const completedAt = installment?.balanceDueAt && isCompletion && timestamp <= Date.now() ? timestamp : undefined;
  if (!recorded.meta.changes) {
    if (completedAt === undefined || installment?.state === "confirmed") return new Response("OK");
    // Retry a matching signed confirmation if the previous provider lookup failed.
    const prior = await env.DB.prepare("SELECT payload_hash AS hash FROM payment_events WHERE id=?").bind(replayKey).first<{hash:string}>();
    if (prior?.hash !== hash) return new Response("OK");
  }

  try {
    // Re-read current status from Seev. A replay or out-of-order failure cannot
    // override a newer successful payment, and webhook major units are never
    // mistaken for the API's minor units.
    if (installment) {
      const { recoverInstallmentPayment } = await import('../../../../../lib/seev-installments');
      const result = await recoverInstallmentPayment(env, installment.id, completedAt);
      if (completedAt !== undefined && result.result === "pending") {
        return new Response("Verification temporarily unavailable", { status: 503 });
      }
    } else await recoverSeevPayment(env, order!.reference, new URL(request.url).origin);
    return new Response("OK");
  } catch {
    // The five-minute recovery task also checks this recorded order.
    return new Response("Verification temporarily unavailable", { status: 503 });
  }
}
