/// <reference types="@cloudflare/workers-types" />

declare namespace Cloudflare {
  interface Env {
    // Disabled unless explicitly enabled after recipient/template review.
    ROOM_HOST_FIRST_POST_ENABLED?: string;
    ROOM_HOST_FIRST_POST_EVENT_SLUG?: string;
    ROOM_HOST_FIRST_POST_HOST_ACCOUNT_ID?: string;
    HANDOVER_TRACKING?: string;
    HANDOVER_RECIPIENT_SPKI?: string;
    HANDOVER_EXPIRES_AT?: string;
    ADMIN_ACCESS_KEY?: string;
    STAFF_LOGIN_DECOY_SECRET?: string;
    ASSETS: Fetcher;
    DB: D1Database;
    AI: Ai;
    OPENAI_API_KEY?: string;
    OPENAI_MODEL?: string;
    OPENAI_GATEWAY_BASE_URL?: string;
    AI_COST_CONTROL_REQUIRED?: string;
    ENVIRONMENT?: string;
    RELEASE_SHA?: string;
    CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
    LOGIN_RATE_LIMITER: RateLimit;
    PUBLIC_WRITE_RATE_LIMITER: RateLimit;
    PAYMENT_RATE_LIMITER: RateLimit;
    PAYMENT_NETWORK_RATE_LIMITER: RateLimit;
    ANALYTICS_RATE_LIMITER: RateLimit;
    AI_RATE_LIMITER: RateLimit;
    EMAIL_DELIVERY_QUEUE?: Queue<{ deliveryId: string }>;
    IMAGES: ImagesBinding;
    PAYSTACK_SECRET_KEY: string;
    SEEV_ENABLED?: string;
    SEEV_CRYPTO_ENABLED?: string;
    SEEV_ENVIRONMENT?: string;
    SEEV_CHECKOUT_API_KEY?: string;
    SEEV_WEBHOOK_SECRET?: string;
    SHUKO_SEEV_MOMO?: string;
    SHUKO_TABLE_DEPOSITS?: string;
    RESEND_API_KEY?: string;
    TRANSACTIONAL_EMAIL_PROVIDER?: string;
    VPS_EMAIL_SIGNING_KEY?: string;
    EMAIL_FROM?: string;
    OPS_ALERT_EMAIL?: string;
    RESEND_WEBHOOK_SECRET?: string;
    VAPID_PUBLIC_KEY?: string;
    VAPID_PRIVATE_KEY?: string;
    VAPID_SUBJECT?: string;
    GOOGLE_WALLET_ISSUER_ID?: string;
    GOOGLE_WALLET_CLASS_ID?: string;
    GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL?: string;
    GOOGLE_WALLET_PRIVATE_KEY?: string;
    APPLE_WALLET_SIGNER_URL?: string;
    APPLE_WALLET_SIGNER_TOKEN?: string;
    APPLE_WALLET_AUTH_SECRET?: string;
    APPLE_WALLET_PASS_TYPE_IDENTIFIER?: string;
    APPLE_WALLET_PUSH_URL?: string;
    THE_ROOM: DurableObjectNamespace<import("./worker/index").TheRoom>;
  }
}
