// Stored provider IDs are independent of the checkout channel (for example, MoMo).
export function paymentProviderLabel(provider: string | null | undefined) {
  switch (provider) {
    case "paystack": return "Paystack";
    case "seevplus": return "SeevCash";
    case "rsvp": return "Free RSVP";
    case "complimentary": return "Complimentary";
    default: return "Provider unavailable";
  }
}
