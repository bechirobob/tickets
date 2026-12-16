import { hasPermission, prepareAudit, type AdminSession } from "./admin-session";

export type ProviderCase = {
  id: string; orderId: string; provider: "paystack" | "seevplus"; kind: "refund" | "settlement";
  status: "pending" | "completed" | "closed_unpaid"; version: number; caseReference: string; amountMinor: number | null;
  currency: string; evidenceAt: string | null; recordedAt: string;
};
const columns = `id, order_id AS orderId, provider, kind, status, version, case_reference AS caseReference,
  amount_minor AS amountMinor, currency, evidence_at AS evidenceAt, recorded_at AS recordedAt`;

export class ProviderCaseError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

type ReviewRefund = { id: string; caseReference: string; amountMinor: number; evidenceAt: string; recordedAt: string };
export type ReviewCapture = { transactionId: string; canRecord: boolean; remainingMinor: number; refunds: ReviewRefund[] };
const chargeContext = `FROM installment_charges c JOIN installment_plans p ON p.order_id=c.order_id
  JOIN orders o ON o.id=c.order_id`;
const verifiedCapture = `c.state='review' AND c.confirmed_at IS NULL
  AND length(trim(c.provider_transaction_id))>0 AND length(trim(c.provider_reference))>0
  AND o.payment_provider='seevplus' AND o.payment_environment=p.environment AND o.currency=p.currency
  AND julianday(CASE WHEN json_valid(p.settlement_snapshot_json)
    THEN json_extract(p.settlement_snapshot_json,'$.tableBalanceDueAt') END) IS NOT NULL`;
const reviewOrderStatus = `o.status IN ('payment_pending','expired','part_paid','requires_refund')`;
const pendingRefund = `(EXISTS(SELECT 1 FROM provider_operation_records r WHERE r.order_id=o.id AND r.kind='refund' AND r.status='pending'
  AND NOT EXISTS(SELECT 1 FROM provider_operation_records n WHERE n.order_id=r.order_id AND n.kind=r.kind AND n.version>r.version))
  OR EXISTS(SELECT 1 FROM payment_refunds r WHERE r.order_id=o.id AND r.status IN ('pending','processing')))`;
// Count each prior order refund reference conservatively once, at its largest
// recorded amount. Order evidence does not tell us which transaction it covered.
const reviewRefundRoom = `MIN(c.amount_minor,
  c.amount_minor+COALESCE((SELECT SUM(a.amount_minor) FROM installment_charges a WHERE a.order_id=o.id AND a.state='confirmed'),0)
    -o.refunded_amount_minor-COALESCE((SELECT SUM(prior.amount) FROM (
      SELECT MAX(r.amount_minor) AS amount FROM provider_operation_records r
      WHERE r.order_id=o.id AND r.kind='refund' AND r.status='completed' GROUP BY lower(trim(r.case_reference))
    ) prior),0)) - COALESCE((SELECT SUM(r.amount_minor) FROM installment_review_refunds r WHERE r.charge_id=c.id),0)`;

export async function readReviewCaptures(db: D1Database, orderIds: string[]) {
  const captures = new Map<string, ReviewCapture>();
  if (!orderIds.length) return captures;
  const { results } = await db.prepare(`SELECT c.id AS chargeId,c.provider_transaction_id AS transactionId,
    (${reviewOrderStatus} AND NOT ${pendingRefund}) AS canRecord, MAX(0, ${reviewRefundRoom}) AS remainingMinor,
    r.id,r.case_reference AS caseReference,r.amount_minor AS amountMinor,r.evidence_at AS evidenceAt,r.recorded_at AS recordedAt
    ${chargeContext} LEFT JOIN installment_review_refunds r ON r.charge_id=c.id
    WHERE c.order_id IN (${orderIds.map(() => "?").join(",")}) AND ${verifiedCapture}
    ORDER BY r.recorded_at DESC,r.id`).bind(...orderIds).all<{
      chargeId: string; transactionId: string; canRecord: number; remainingMinor: number;
    } & (ReviewRefund | { id: null; caseReference: null; amountMinor: null; evidenceAt: null; recordedAt: null })>();
  for (const { chargeId, transactionId, canRecord, remainingMinor, ...refund } of results) {
    let capture = captures.get(chargeId);
    if (!capture) captures.set(chargeId, capture = { transactionId, canRecord: Boolean(canRecord), remainingMinor, refunds: [] });
    if (refund.id !== null) capture.refunds.push(refund);
  }
  return captures;
}

async function recordReviewRefund(db: D1Database, session: AdminSession, input: {
  operationId: string; orderId: string; chargeId: string; reference: string; amount: number; evidenceAt: string; now: string;
}) {
  const { operationId, orderId, chargeId, reference, amount, evidenceAt, now } = input;
  // The write uses the same conditions as the error read, including the caps,
  // so concurrent submissions/verification cannot rely on stale preflight data.
  const context = `SELECT c.id, (${verifiedCapture} AND ${reviewOrderStatus}) AS eligible,
    julianday(?)>=julianday(c.created_at) AS validDate,
    ${pendingRefund} AS pendingRefund,
    EXISTS(SELECT 1 FROM provider_operation_records r WHERE r.provider='seevplus' AND r.kind='refund' AND lower(trim(r.case_reference))=lower(?)) AS duplicateReference,
    EXISTS(SELECT 1 FROM provider_operation_records r WHERE r.id=?) AS duplicateOperation,
    ${reviewRefundRoom} AS remaining
    ${chargeContext} WHERE c.id=? AND c.order_id=?`;
  const contextArgs = [evidenceAt, reference, operationId, chargeId, orderId];
  await db.batch([
    db.prepare(`INSERT INTO installment_review_refunds(id,charge_id,case_reference,amount_minor,evidence_at,recorded_at)
      SELECT ?,id,?,?,?,? FROM (${context})
      WHERE eligible AND validDate AND NOT pendingRefund AND NOT duplicateReference AND NOT duplicateOperation AND remaining>=?
      ON CONFLICT DO NOTHING`).bind(operationId, reference, amount, evidenceAt, now, ...contextArgs, amount),
    prepareAudit(db, { session, action: "payments.review_charge_refund_recorded", targetType: "installment_charge", targetId: chargeId,
      outcome: "success", detail: JSON.stringify({ orderId, provider: "seevplus", caseReference: reference, amountMinor: amount }),
      requestId: operationId, onlyAfterChange: true }),
  ]);
  const saved = await db.prepare(`SELECT r.id,r.charge_id AS chargeId,c.order_id AS orderId,r.case_reference AS caseReference,
    r.amount_minor AS amountMinor,r.evidence_at AS evidenceAt,r.recorded_at AS recordedAt
    FROM installment_review_refunds r JOIN installment_charges c ON c.id=r.charge_id WHERE r.id=?`)
    .bind(operationId).first<ReviewRefund & { chargeId: string; orderId: string }>();
  if (saved) {
    if (saved.chargeId === chargeId && saved.orderId === orderId && saved.caseReference === reference
      && saved.amountMinor === amount && saved.evidenceAt === evidenceAt) return { result: "provider_case_recorded", case: saved };
    throw new ProviderCaseError("This submission was already used for different details.", 409);
  }
  const live = await db.prepare(context).bind(...contextArgs).first<{
    eligible: number; validDate: number; pendingRefund: number; duplicateReference: number; duplicateOperation: number; remaining: number;
  }>();
  if (!live) throw new ProviderCaseError("Charge not found on this order.", 404);
  if (!live.eligible) throw new ProviderCaseError("Only a verified captured table charge still in review can have a charge refund.", 409);
  if (!live.validDate) throw new ProviderCaseError("The completed date is before this charge.");
  if (live.pendingRefund) throw new ProviderCaseError("Resolve the pending refund for this order before recording charge refund evidence.", 409);
  if (live.duplicateOperation) throw new ProviderCaseError("This submission was already used for different details.", 409);
  if (live.duplicateReference || await db.prepare("SELECT id FROM installment_review_refunds WHERE case_reference=? COLLATE NOCASE").bind(reference).first())
    throw new ProviderCaseError("This provider case reference already belongs to a refund record.", 409);
  if (amount > live.remaining) throw new ProviderCaseError("The external refund exceeds the remaining captured amount for this charge.", 409);
  throw new ProviderCaseError("The charge refund changed. Refresh orders and check the provider before trying again.", 409);
}

export async function readProviderCases(db: D1Database, orderIds: string[]): Promise<ProviderCase[]> {
  if (!orderIds.length) return [];
  const ids = [...new Set(orderIds)].slice(0, 100);
  const result = await db.prepare(`SELECT ${columns} FROM provider_operation_records r
    WHERE r.order_id IN (${ids.map(() => "?").join(",")})
      AND NOT EXISTS (SELECT 1 FROM provider_operation_records n WHERE n.order_id=r.order_id AND n.kind=r.kind AND n.version>r.version)
    ORDER BY r.recorded_at DESC`).bind(...ids).all<ProviderCase>();
  return result.results;
}

export async function recordProviderCase(db: D1Database, session: AdminSession, input: Record<string, unknown>) {
  if (!hasPermission(session, "orders.manage")) throw new ProviderCaseError("Finance access is required.", 403);
  const { operationId, orderId, chargeId, kind, status, expectedVersion, caseReference, amountMinor, evidenceAt, confirmed, confirmedNoRefund } = input;
  if (typeof operationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId)
    || typeof orderId !== "string" || !orderId || orderId.length > 160
    || (kind !== "refund" && kind !== "settlement") || (status !== "pending" && status !== "completed" && status !== "closed_unpaid")
    || (chargeId === undefined && (!Number.isSafeInteger(expectedVersion) || Number(expectedVersion) < 0 || Number(expectedVersion) > 100_000))
    || typeof caseReference !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 ._:/-]{1,119}$/.test(caseReference.trim())
    || confirmed !== true) throw new ProviderCaseError("Check the case details and confirm you checked the provider record.");
  if (chargeId !== undefined && (typeof chargeId !== "string" || !chargeId || chargeId.length > 160
    || kind !== "refund" || status !== "completed" || confirmedNoRefund === true))
    throw new ProviderCaseError("Choose a charge and record only a completed refund for it.");
  if (status === "closed_unpaid" && (kind !== "refund" || confirmedNoRefund !== true))
    throw new ProviderCaseError("Confirm in the provider record that no refund was made for this pending case.");
  const reference = caseReference.trim();
  const amount = kind === "refund" ? amountMinor : null;
  if (kind === "refund" && (!Number.isSafeInteger(amount) || Number(amount) < 1)) throw new ProviderCaseError("Enter a valid refund amount.");
  if (kind === "settlement" && amountMinor != null) throw new ProviderCaseError("Settlement evidence does not use the checkout amount.");
  const now = new Date().toISOString();
  const evidence = status === "completed" && typeof evidenceAt === "string" ? evidenceAt : null;
  if (status === "completed" && (!evidence || !/^\d{4}-\d{2}-\d{2}T/.test(evidence)
    || !Number.isFinite(Date.parse(evidence)) || Date.parse(evidence) > Date.now() + 60_000))
    throw new ProviderCaseError("Enter the completed date shown in the provider record.");
  if (status !== "completed" && evidenceAt != null && evidenceAt !== "") throw new ProviderCaseError("Only completed cases can have a completed date.");
  const normalizedEvidence = evidence ? new Date(evidence).toISOString() : null;
  if (typeof chargeId === "string" && normalizedEvidence) {
    return recordReviewRefund(db, session, { operationId, orderId, chargeId, reference, amount: Number(amount), evidenceAt: normalizedEvidence, now });
  }
  const order = await db.prepare(`SELECT payment_provider AS provider, currency, CASE WHEN EXISTS(SELECT 1 FROM installment_plans p WHERE p.order_id=orders.id) THEN COALESCE((SELECT SUM(c.amount_minor) FROM installment_charges c WHERE c.order_id=orders.id AND c.state='confirmed'),0) ELSE total_amount_minor END AS total,
    refunded_amount_minor AS refunded, payment_verified_at AS verifiedAt, created_at AS createdAt, status FROM orders WHERE id=?`)
    .bind(orderId).first<{ provider: string; currency: string; total: number; refunded: number; verifiedAt: string | null; createdAt: string; status: string }>();
  if (!order) throw new ProviderCaseError("Order not found.", 404);
  if (!["paystack", "seevplus"].includes(order.provider) || !order.verifiedAt || !["paid", "part_paid", "requires_refund", "refund_pending", "refunded", "disputed"].includes(order.status))
    throw new ProviderCaseError("Only verified paid-provider orders can have a provider case.");
  if (normalizedEvidence && normalizedEvidence < order.createdAt) throw new ProviderCaseError("The completed date is before this order.");
  // A case records external evidence only. It never changes payment totals, ticket
  // validity, settlement balances or provider state.
  const existing = await db.prepare(`SELECT ${columns} FROM provider_operation_records WHERE id=?`).bind(operationId).first<ProviderCase>();
  if (existing) {
    if (existing.orderId === orderId && existing.kind === kind && existing.status === status
      && existing.version === Number(expectedVersion) + 1 && existing.caseReference === reference
      && existing.amountMinor === amount && existing.evidenceAt === normalizedEvidence) return { result: "provider_case_recorded", case: existing };
    throw new ProviderCaseError("This submission was already used for different details.", 409);
  }
  if (kind === "refund" && Number(amount) > order.total - order.refunded) throw new ProviderCaseError("The external refund exceeds the amount not already refunded by the provider.");
  if (kind === "refund" && status !== "completed" &&
    await db.prepare("SELECT id FROM provider_operation_records WHERE order_id=? AND kind='refund' AND status='completed' LIMIT 1").bind(orderId).first())
    throw new ProviderCaseError("Completed refund evidence needs finance review; it cannot be reopened or closed as unpaid.", 409);
  if (status === "closed_unpaid") {
    const previous = (await readProviderCases(db, [orderId])).find(item => item.kind === "refund");
    if (!previous || previous.status !== "pending" || previous.version !== expectedVersion
      || previous.caseReference !== reference || previous.amountMinor !== amount)
      throw new ProviderCaseError("Close only the current pending case, keeping its reference and amount. Refresh orders first.", 409);
  }
  const transitionGuard = kind === "refund" && status !== "completed"
    ? "AND NOT EXISTS (SELECT 1 FROM provider_operation_records r WHERE r.order_id=orders.id AND r.kind='refund' AND r.status='completed')" : "";
  const closureGuard = status === "closed_unpaid"
    ? "AND EXISTS (SELECT 1 FROM provider_operation_records r WHERE r.order_id=orders.id AND r.kind='refund' AND r.status='pending' AND r.version=? AND r.case_reference=? AND r.amount_minor=?)" : "";
  const version = Number(expectedVersion) + 1;
  const conflict = "The case or provider refund changed. Refresh orders and check the provider before trying again.";
  try {
    const results = await db.batch([
      db.prepare(`INSERT INTO provider_operation_records
        (id,order_id,provider,kind,status,version,case_reference,amount_minor,currency,evidence_at,recorded_by,recorded_at)
        SELECT ?,id,payment_provider,?,?,?,?,?,currency,?,?,? FROM orders
        WHERE id=? AND payment_provider=? AND payment_verified_at IS NOT NULL
          AND (?=(SELECT COALESCE(MAX(version),0) FROM provider_operation_records WHERE order_id=orders.id AND kind=?))
          AND (?<>'refund' OR (
            ?<=CASE WHEN EXISTS(SELECT 1 FROM installment_plans p WHERE p.order_id=orders.id) THEN COALESCE((SELECT SUM(c.amount_minor) FROM installment_charges c WHERE c.order_id=orders.id AND c.state='confirmed'),0) ELSE total_amount_minor END-refunded_amount_minor
            AND NOT EXISTS (SELECT 1 FROM payment_refunds WHERE order_id=orders.id AND status IN ('pending','processing'))))
          ${transitionGuard} ${closureGuard}`)
        .bind(operationId,kind,status,version,reference,amount,normalizedEvidence,session.accountId ?? session.email,now,
          orderId,order.provider,expectedVersion,kind,kind,amount,...(status === "closed_unpaid" ? [expectedVersion,reference,amount] : [])),
      db.prepare(`UPDATE orders SET status='requires_refund',failure_reason='Installment refund evidence requires payment reconciliation.',payment_updated_at=?
        WHERE id=? AND EXISTS(SELECT 1 FROM installment_plans p WHERE p.order_id=orders.id)
        AND EXISTS(SELECT 1 FROM provider_operation_records r WHERE r.id=? AND r.kind='refund' AND r.status IN ('pending','completed'))`)
        .bind(now,orderId,operationId),
      db.prepare(`UPDATE tickets SET status='voided' WHERE order_id=? AND status='issued'
        AND EXISTS(SELECT 1 FROM installment_plans p JOIN orders o ON o.id=p.order_id WHERE o.id=tickets.order_id AND o.status='requires_refund')`)
        .bind(orderId),
      db.prepare(`INSERT INTO operational_audit_events
        (id,actor_account_id,actor_email,actor_role,action,target_type,target_id,outcome,detail,request_id,created_at)
        SELECT ?,?,?,?,'payments.provider_case_recorded','order',order_id,'success',?,?,?
        FROM provider_operation_records WHERE id=?`)
        .bind("provider-case/" + operationId,session.accountId ?? null,session.email,session.role,
          JSON.stringify({ kind,status,version,provider:order.provider }),operationId,now,operationId),
    ]);
    if (!results[0].meta.changes) throw new ProviderCaseError(conflict, 409);
  } catch (error) {
    if (error instanceof ProviderCaseError) throw error;
    if (String(error).includes("This provider case reference already belongs to a charge refund."))
      throw new ProviderCaseError("This provider case reference already belongs to a charge refund.", 409);
    if (String(error).includes("This submission already belongs to a charge refund."))
      throw new ProviderCaseError("This submission was already used for different details.", 409);
    // Unique version and audit IDs make concurrent submissions fail atomically.
    if (/UNIQUE constraint failed/.test(String(error))) throw new ProviderCaseError(conflict, 409);
    throw error;
  }
  const recorded = await db.prepare(`SELECT ${columns} FROM provider_operation_records WHERE id=?`).bind(operationId).first<ProviderCase>();
  return { result: "provider_case_recorded", case: recorded };
}
