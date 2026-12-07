export default function VipTablePerks({ sharedDescription }: { sharedDescription: string }) {
  return <details className="vip-table-perks">
    <summary>What’s included</summary>
    <p>VIP badge and a private line to the host when concierge is open.</p>
    {sharedDescription ? <p>{sharedDescription}</p> : null}
  </details>;
}