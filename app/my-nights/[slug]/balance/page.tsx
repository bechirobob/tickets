import { headers } from "next/headers";
import Link from "next/link";
import { readAttendeeIdentity } from "../../../../lib/attendee-auth";
import { canManageInstallmentOrder } from "../../../../lib/installment-access";
import { installmentBalanceForBuyer, readInstallmentBalance } from "../../../../lib/installment-ledger";
import { tableReservations } from "../../../../lib/table-reservations";
import { formatGhanaCedis } from "../../../../lib/ticket-tiers";
import BrandLogo from "../../../brand-logo";
import InstallmentBalance from "../installment-balance";

export const dynamic = "force-dynamic";

export default async function TableBalancePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { env } = await import("cloudflare:workers");
  const cookieHeader = (await headers()).get("cookie");
  const identity = await readAttendeeIdentity(env.DB, cookieHeader);
  const rows = identity ? (await tableReservations(env.DB, identity.normalizedEmail, slug)).results : [];
  const reservations = identity ? (await Promise.all(rows.map(async (order) => {
    if (!await canManageInstallmentOrder(env.DB, { orderId: order.id, identity, cookieHeader })) return null;
    const balance = await readInstallmentBalance(env.DB, order.id);
    return balance?.balanceDueAt && balance.balanceMinor > 0 ? { order, balance: installmentBalanceForBuyer(balance) } : null;
  }))).filter((reservation) => reservation !== null) : [];

  return <main className="ticket-access supporting-box-office">
    <header>
      <Link href="/my-nights">My Nights</Link>
      <Link href="/" aria-label="BeCore Tickets home"><BrandLogo /></Link>
    </header>
    <section aria-labelledby="table-reservations">
      <h1 id="table-reservations">Table reservations</h1>
      {!identity ? <p>Open My Nights and request an access link using your booking email.</p> : null}
      {identity && !reservations.length ? <p>No table balances are due on this account. Paid tickets are in <Link href={`/my-nights/${slug}?view=passes`}>My Nights</Link>.</p> : null}
      {reservations.map(({ order, balance }) => <article key={order.id}>
        <h2>{order.tierName ?? "Table reservation"}</h2>
        <p>Reservation receipt {order.reference}</p>
        <p>Booking total {formatGhanaCedis(order.totalMinor)}</p>
        <InstallmentBalance orderId={order.id} currency={order.currency} canPay {...balance} />
      </article>)}
    </section>
  </main>;
}
