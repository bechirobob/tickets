import { sql } from "drizzle-orm";
import { blob, check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const bookingFeeRules = sqliteTable("booking_fee_rules", {
  id: text("id").primaryKey(),
  percentageBasisPoints: integer("percentage_basis_points").notNull(),
  scope: text("scope", { enum: ["global", "event", "organizer"] }).notNull(),
  scopeId: text("scope_id"),
  effectiveAt: text("effective_at").notNull(),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
}, (table) => [index("booking_fee_scope_idx").on(table.scope, table.scopeId, table.effectiveAt)]);

export const orders = sqliteTable("orders", {
  id: text("id").primaryKey(),
  reference: text("reference").notNull(),
  eventSlug: text("event_slug").notNull(),
  ticketType: text("ticket_type").notNull().default("general"),
  quantity: integer("quantity").notNull(),
  faceAmountMinor: integer("face_amount_minor").notNull(),
  bookingFeeMinor: integer("booking_fee_minor").notNull(),
  totalAmountMinor: integer("total_amount_minor").notNull(),
  currency: text("currency").notNull().default("GHS"),
  customerEmail: text("customer_email").notNull(),
  customerPhone: text("customer_phone").notNull(),
  customerName: text("customer_name"),
  checkoutAttendeeId: text("checkout_attendee_id"),
  announcementsOptIn: integer("announcements_opt_in").notNull().default(0),
  paymentChannel: text("payment_channel").notNull(),
  status: text("status", { enum: ["payment_pending", "part_paid", "paid", "failed", "refund_pending", "refunded", "expired", "requires_refund", "disputed"] }).notNull(),
  paystackReference: text("paystack_reference"),
  paystackTransactionId: text("paystack_transaction_id"),
  paystackStatus: text("paystack_status"),
  paymentProvider: text("payment_provider", { enum: ["paystack", "seevplus", "rsvp", "complimentary"] }).notNull().default("paystack"),
  providerReference: text("provider_reference"),
  providerTransactionId: text("provider_transaction_id"),
  providerStatus: text("provider_status"),
  paymentEnvironment: text("payment_environment"),
  ticketTierId: text("ticket_tier_id"),
  unitQuantity: integer("unit_quantity").notNull().default(1),
  reservationExpiresAt: text("reservation_expires_at"),
  paymentUpdatedAt: text("payment_updated_at"),
  paymentVerifiedAt: text("payment_verified_at"),
  promoterCode: text("promoter_code"),
  promoterCommissionBps: integer("promoter_commission_bps").notNull().default(0),
  couponId: text("coupon_id"),
  discountMinor: integer("discount_minor").notNull().default(0),
  waitlistEntryId: text("waitlist_entry_id"),
  failureReason: text("failure_reason"),
  refundStatus: text("refund_status"),
  refundedAmountMinor: integer("refunded_amount_minor").notNull().default(0),
  disputeStatus: text("dispute_status"),
  createdAt: text("created_at").notNull(),
  paidAt: text("paid_at"),
}, (table) => [
  uniqueIndex("orders_reference_unique").on(table.reference),
  index("orders_event_status_idx").on(table.eventSlug, table.status),
  uniqueIndex("orders_provider_reference_unique").on(table.paymentProvider, table.providerReference),
]);

export const seevCheckoutSessions = sqliteTable("seev_checkout_sessions", {
  orderId: text("order_id").primaryKey().references(() => orders.id),
  requestJson: text("request_json"),
  checkoutUrl: text("checkout_url"),
  createdAt: text("created_at").notNull(),
  checkedAt: text("checked_at"),
  leaseUntil: text("lease_until"),
  lastError: text("last_error"),
});

export const attendeeProfiles = sqliteTable("attendee_profiles", {
  id: text("id").primaryKey(),
  normalizedEmail: text("normalized_email").notNull(),
  phone: text("phone"),
  displayName: text("display_name").notNull(),
  emailVerifiedAt: text("email_verified_at"),
  status: text("status", { enum: ["active", "suspended"] }).notNull().default("active"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("attendee_profiles_verified_email_unique")
    .on(table.normalizedEmail)
    .where(sql`${table.emailVerifiedAt} IS NOT NULL`),
  index("attendee_profiles_email_idx").on(table.normalizedEmail, table.emailVerifiedAt),
]);

export const attendeeSessions = sqliteTable("attendee_sessions", {
  id: text("id").primaryKey(),
  attendeeId: text("attendee_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  lastSeenAt: text("last_seen_at").notNull(),
  revokedAt: text("revoked_at"),
}, (table) => [
  uniqueIndex("attendee_sessions_token_unique").on(table.tokenHash),
  index("attendee_sessions_attendee_idx").on(table.attendeeId, table.expiresAt),
]);

export const orderAccessGrants = sqliteTable("order_access_grants", {
  orderId: text("order_id").primaryKey(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  claimedAt: text("claimed_at"),
  claimedSessionId: text("claimed_session_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [uniqueIndex("order_access_grants_token_unique").on(table.tokenHash)]);

export const paymentEvents = sqliteTable("payment_events", {
  id: text("id").primaryKey(),
  eventType: text("event_type").notNull(),
  reference: text("reference").notNull(),
  receivedAt: text("received_at").notNull(),
  payloadHash: text("payload_hash").notNull(),
}, (table) => [uniqueIndex("payment_events_payload_unique").on(table.payloadHash)]);

export const tickets = sqliteTable("tickets", {
  id: text("id").primaryKey(),
  orderId: text("order_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  ticketType: text("ticket_type").notNull(),
  admissionNumber: integer("admission_number"),
  qrTokenHash: text("qr_token_hash").notNull(),
  status: text("status", { enum: ["issued", "transferred", "checked_in", "voided", "refunded"] }).notNull(),
  issuedAt: text("issued_at").notNull(),
  checkedInAt: text("checked_in_at"),
  checkedInBy: text("checked_in_by"),
  checkedInGate: text("checked_in_gate"),
}, (table) => [
  uniqueIndex("tickets_qr_token_unique").on(table.qrTokenHash),
  uniqueIndex("tickets_order_admission_unique").on(table.orderId, table.admissionNumber),
  index("tickets_order_idx").on(table.orderId),
]);

export const ticketGateCredentials = sqliteTable("ticket_gate_credentials", {
  ticketId: text("ticket_id").primaryKey(),
  token: text("token").notNull(),
  issuedAt: text("issued_at").notNull(),
  rotatedAt: text("rotated_at"),
}, (table) => [uniqueIndex("ticket_gate_credentials_token_unique").on(table.token)]);

export const ticketAssignments = sqliteTable("ticket_assignments", {
  ticketId: text("ticket_id").primaryKey(),
  attendeeId: text("attendee_id").notNull(),
  assignedBy: text("assigned_by").notNull(),
  status: text("status", { enum: ["active", "revoked"] }).notNull().default("active"),
  assignedAt: text("assigned_at").notNull(),
  revokedAt: text("revoked_at"),
}, (table) => [index("ticket_assignments_attendee_idx").on(table.attendeeId, table.status)]);

export const hosts = sqliteTable("hosts", {
  deletedAt: text("deleted_at"),
  directoryListed: integer("directory_listed").notNull().default(0),
  id: text("id").primaryKey(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  bio: text("bio").notNull(),
  city: text("city").notNull().default("Accra"),
  verificationStatus: text("verification_status", { enum: ["verified", "reviewed", "unverified"] }).notNull().default("reviewed"),
  profileImageUrl: text("profile_image_url"),
  fullName: text("full_name"),
  brandName: text("brand_name"),
  brandLogoUrl: text("brand_logo_url"),
  instagramHandle: text("instagram_handle"),
  snapchatHandle: text("snapchat_handle"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [uniqueIndex("hosts_slug_unique").on(table.slug)]);

export const eventHosts = sqliteTable("event_hosts", {
  eventSlug: text("event_slug").notNull(),
  hostId: text("host_id").notNull(),
  role: text("role").notNull().default("Host"),
  isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("event_hosts_unique").on(table.eventSlug, table.hostId),
  index("event_hosts_host_idx").on(table.hostId, table.eventSlug),
]);

export const attendeeHostFollows = sqliteTable("attendee_host_follows", {
  attendeeId: text("attendee_id").notNull(),
  hostId: text("host_id").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("attendee_host_follows_unique").on(table.attendeeId, table.hostId),
  index("attendee_host_follows_host_idx").on(table.hostId, table.createdAt),
]);

export const attendeeEventPreferences = sqliteTable("attendee_event_preferences", {
  attendeeId: text("attendee_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  attendeeVisible: integer("attendee_visible", { mode: "boolean" }).notNull().default(false),
  keepPosted: integer("keep_posted", { mode: "boolean" }).notNull().default(false),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("attendee_event_preferences_unique").on(table.attendeeId, table.eventSlug),
  index("attendee_event_preferences_event_idx").on(table.eventSlug, table.keepPosted),
]);

export const confirmationDeliveries = sqliteTable("confirmation_deliveries", {
  id: text("id").primaryKey(), orderId: text("order_id"),
  status: text("status").notNull().default("pending"), leaseToken: text("lease_token"), leaseUntil: text("lease_until"),
  createdAt: text("created_at").notNull(), completedAt: text("completed_at"),
}, table => [index("confirmation_deliveries_pending_idx").on(table.status, table.leaseUntil)]);

export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: text("id").primaryKey(),
  attendeeId: text("attendee_id").notNull(),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  lastSuccessAt: text("last_success_at"),
  failureCount: integer("failure_count").notNull().default(0),
  confirmationUpdates: integer("confirmation_updates").notNull().default(0),
  roomUpdates: integer("room_updates").notNull().default(1),
  hostUpdates: integer("host_updates").notNull().default(0),
  revokedAt: text("revoked_at"),
}, (table) => [
  uniqueIndex("push_subscriptions_endpoint_unique").on(table.endpoint),
  index("push_subscriptions_attendee_idx").on(table.attendeeId, table.revokedAt),
]);

export const notificationPreferences = sqliteTable("notification_preferences", {
  attendeeId: text("attendee_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  roomMessages: integer("room_messages", { mode: "boolean" }).notNull().default(true),
  hostUpdates: integer("host_updates", { mode: "boolean" }).notNull().default(true),
  mutedUntil: text("muted_until"),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("notification_preferences_attendee_event_unique").on(table.attendeeId, table.eventSlug),
  index("notification_preferences_event_idx").on(table.eventSlug, table.roomMessages, table.mutedUntil),
]);

export const attendeeNotifications = sqliteTable("attendee_notifications", {
  id: text("id").primaryKey(),
  attendeeId: text("attendee_id").notNull(),
  eventSlug: text("event_slug"),
  kind: text("kind", { enum: ["room_message", "host_update", "ticket_transfer", "gate_update", "event_reminder", "test", "waitlist_offer", "payment_recovery", "event_status", "support_update", "purchase_confirmation", "registration_update"] }).notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  url: text("url").notNull(),
  sourceId: text("source_id"),
  createdAt: text("created_at").notNull(),
  readAt: text("read_at"),
}, (table) => [
  index("attendee_notifications_inbox_idx").on(table.attendeeId, table.readAt, table.createdAt),
  uniqueIndex("attendee_notifications_source_unique").on(table.attendeeId, table.kind, table.sourceId),
]);

export const ticketTransfers = sqliteTable("ticket_transfers", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id").notNull(),
  senderAttendeeId: text("sender_attendee_id").notNull(),
  recipientEmail: text("recipient_email").notNull(),
  tokenHash: text("token_hash").notNull(),
  status: text("status", { enum: ["pending", "accepted", "cancelled", "expired"] }).notNull().default("pending"),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  acceptedAt: text("accepted_at"),
  cancelledAt: text("cancelled_at"),
  recipientAttendeeId: text("recipient_attendee_id"),
  claimedSessionId: text("claimed_session_id"),
}, (table) => [
  uniqueIndex("ticket_transfers_token_unique").on(table.tokenHash),
  index("ticket_transfers_ticket_status_idx").on(table.ticketId, table.status, table.expiresAt),
  index("ticket_transfers_sender_idx").on(table.senderAttendeeId, table.status, table.createdAt),
]);

export const gateCheckinEvents = sqliteTable("gate_checkin_events", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  action: text("action", { enum: ["check_in", "undo"] }).notNull(),
  gate: text("gate").notNull(),
  actorAccountId: text("actor_account_id").notNull(),
  actorEmail: text("actor_email").notNull(),
  deviceId: text("device_id"),
  clientScanId: text("client_scan_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("gate_checkin_events_client_scan_unique").on(table.clientScanId),
  index("gate_checkin_events_ticket_idx").on(table.ticketId, table.createdAt),
  index("gate_checkin_events_event_idx").on(table.eventSlug, table.createdAt),
]);

export const attendeePrivacySettings = sqliteTable("attendee_privacy_settings", {
  attendeeId: text("attendee_id").primaryKey(),
  defaultAttendeeVisible: integer("default_attendee_visible", { mode: "boolean" }).notNull().default(false),
  allowHostUpdates: integer("allow_host_updates", { mode: "boolean" }).notNull().default(true),
  updatedAt: text("updated_at").notNull(),
});

export const eventQuestions = sqliteTable("event_questions", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  prompt: text("prompt").notNull(),
  kind: text("kind", { enum: ["text", "choice"] }).notNull().default("text"),
  optionsJson: text("options_json"),
  required: integer("required", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  status: text("status", { enum: ["active", "closed"] }).notNull().default("active"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("event_questions_event_idx").on(table.eventSlug, table.status, table.sortOrder)]);

export const attendeeQuestionAnswers = sqliteTable("attendee_question_answers", {
  questionId: text("question_id").notNull(),
  attendeeId: text("attendee_id").notNull(),
  answer: text("answer").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("attendee_question_answers_unique").on(table.questionId, table.attendeeId),
  index("attendee_question_answers_attendee_idx").on(table.attendeeId, table.updatedAt),
]);

export const eventUpdates = sqliteTable("event_updates", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  publishedAt: text("published_at").notNull(),
  publishedBy: text("published_by").notNull(),
}, (table) => [index("event_updates_event_idx").on(table.eventSlug, table.publishedAt)]);

export const roomReports = sqliteTable("room_reports", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  reporterAttendeeId: text("reporter_attendee_id").notNull(),
  messageId: text("message_id").notNull(),
  reason: text("reason", { enum: ["harassment", "spam", "impersonation", "unsafe", "other"] }).notNull(),
  details: text("details"),
  status: text("status", { enum: ["open", "reviewed", "actioned", "dismissed"] }).notNull().default("open"),
  createdAt: text("created_at").notNull(),
  resolvedAt: text("resolved_at"),
  resolvedBy: text("resolved_by"),
}, (table) => [index("room_reports_event_status_idx").on(table.eventSlug, table.status, table.createdAt)]);

export const roomBlocks = sqliteTable("room_blocks", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  blockerAttendeeId: text("blocker_attendee_id").notNull(),
  blockedAttendeeId: text("blocked_attendee_id").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("room_blocks_pair_unique").on(table.eventSlug, table.blockerAttendeeId, table.blockedAttendeeId),
  index("room_blocks_blocker_idx").on(table.blockerAttendeeId, table.eventSlug),
]);

export const roomModerationActions = sqliteTable("room_moderation_actions", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  actor: text("actor").notNull(),
  action: text("action", { enum: ["announcement", "pin", "unpin", "remove_message", "remove_flash", "suspend_attendee", "restore_attendee"] }).notNull(),
  messageId: text("message_id"),
  targetAttendeeId: text("target_attendee_id"),
  note: text("note"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("room_moderation_event_idx").on(table.eventSlug, table.createdAt)]);

export const roomSettings = sqliteTable("room_settings", {
  eventSlug: text("event_slug").primaryKey(),
  emergencyReadOnly: integer("emergency_read_only", { mode: "boolean" }).notNull().default(false),
  slowModeSeconds: integer("slow_mode_seconds").notNull().default(0),
  archivedAt: text("archived_at"),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by").notNull(),
});

export const eventMemories = sqliteTable("event_memories", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  imageUrl: text("image_url"),
  publishedAt: text("published_at").notNull(),
  publishedBy: text("published_by").notNull(),
}, (table) => [index("event_memories_event_idx").on(table.eventSlug, table.publishedAt)]);

export const roomSuspensions = sqliteTable("room_suspensions", {
  eventSlug: text("event_slug").notNull(),
  attendeeId: text("attendee_id").notNull(),
  reason: text("reason").notNull(),
  suspendedAt: text("suspended_at").notNull(),
  suspendedBy: text("suspended_by").notNull(),
  restoredAt: text("restored_at"),
  restoredBy: text("restored_by"),
}, (table) => [
  uniqueIndex("room_suspensions_event_attendee_unique").on(table.eventSlug, table.attendeeId),
  index("room_suspensions_active_idx").on(table.eventSlug, table.restoredAt),
]);

export const roomFlashes = sqliteTable("room_flashes", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  attendeeId: text("attendee_id").notNull(),
  imageData: blob("image_data", { mode: "buffer" }),
  contentType: text("content_type").notNull().default("image/webp"),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  byteSize: integer("byte_size").notNull(),
  status: text("status", { enum: ["active", "hidden", "deleted"] }).notNull().default("active"),
  moderationResult: text("moderation_result", { enum: ["allowed", "reported", "moderator_removed", "owner_removed", "expired"] }).notNull().default("allowed"),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  deletedAt: text("deleted_at"),
}, (table) => [
  index("room_flashes_event_status_idx").on(table.eventSlug, table.status, table.createdAt),
  index("room_flashes_expiry_idx").on(table.status, table.expiresAt),
  index("room_flashes_attendee_idx").on(table.attendeeId, table.eventSlug, table.status),
]);

export const roomFlashViews = sqliteTable("room_flash_views", {
  flashId: text("flash_id").notNull(),
  attendeeId: text("attendee_id").notNull(),
  viewId: text("view_id").notNull(),
  openedAt: text("opened_at").notNull(),
  viewUntil: text("view_until").notNull(),
}, (table) => [uniqueIndex("room_flash_views_guest_unique").on(table.flashId, table.attendeeId)]);

export const roomFlashReports = sqliteTable("room_flash_reports", {
  id: text("id").primaryKey(),
  flashId: text("flash_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  reporterAttendeeId: text("reporter_attendee_id").notNull(),
  reason: text("reason", { enum: ["nonconsensual", "explicit", "unsafe", "spam", "other"] }).notNull(),
  details: text("details"),
  status: text("status", { enum: ["open", "actioned", "dismissed"] }).notNull().default("open"),
  createdAt: text("created_at").notNull(),
  resolvedAt: text("resolved_at"),
  resolvedBy: text("resolved_by"),
}, (table) => [
  uniqueIndex("room_flash_reports_reporter_unique").on(table.flashId, table.reporterAttendeeId),
  index("room_flash_reports_event_status_idx").on(table.eventSlug, table.status, table.createdAt),
]);

export const roomFlashModerationEvents = sqliteTable("room_flash_moderation_events", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  attendeeId: text("attendee_id").notNull(),
  outcome: text("outcome", { enum: ["allowed", "blocked", "unavailable"] }).notNull(),
  detail: text("detail"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("room_flash_moderation_event_idx").on(table.eventSlug, table.createdAt)]);

export const partySubmissions = sqliteTable("party_submissions", {
  id: text("id").primaryKey(),
  organizerName: text("organizer_name").notNull(),
  hostIds: text("host_ids"),
  contactName: text("contact_name").notNull(),
  contactEmail: text("contact_email").notNull(),
  contactPhone: text("contact_phone").notNull(),
  title: text("title").notNull(),
  concept: text("concept").notNull(),
  venueName: text("venue_name").notNull(),
  venueMapUrl: text("venue_map_url"),
  area: text("area").notNull(),
  startsAt: text("starts_at").notNull(),
  endsAt: text("ends_at").notNull(),
  vibe: text("vibe", { enum: ["Late night", "Day party", "Alté", "Amapiano"] }).notNull(),
  lineup: text("lineup").notNull(),
  capacity: integer("capacity").notNull(),
  priceFromMinor: integer("price_from_minor").notNull(),
  ageRestriction: text("age_restriction").notNull(),
  socialUrl: text("social_url"),
  posterObjectKey: text("poster_object_key"),
  posterContentType: text("poster_content_type"),
  posterData: blob("poster_data", { mode: "buffer" }),
  status: text("status", { enum: ["draft", "submitted", "in_review", "changes_requested", "approved", "rejected", "scheduled", "published", "unpublished", "archived"] }).notNull(),
  organizerAccessPending: integer("organizer_access_pending").notNull().default(0),
  reviewNote: text("review_note"),
  curationNote: text("curation_note"),
  tagline: text("tagline"),
  scheduledPublishAt: text("scheduled_publish_at"),
  publishedAt: text("published_at"),
  eventSlug: text("event_slug"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("party_submissions_access_pending_idx").on(table.organizerAccessPending),
  index("party_submissions_status_idx").on(table.status, table.createdAt),
  index("party_submissions_contact_email_idx").on(table.contactEmail, table.createdAt),
  uniqueIndex("party_submissions_event_slug_unique").on(table.eventSlug),
]);

export const organizerInvitations = sqliteTable("organizer_invitations", {
  accountId: text("account_id").primaryKey().notNull().references(() => staffAccounts.id, { onDelete: "cascade" }),
  id: text("id").notNull().unique(),
  tokenHash: text("token_hash").notNull().unique(),
  accountEmail: text("account_email").notNull(),
  accountPasswordHash: text("account_password_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  usedAt: text("used_at"),
  claimId: text("claim_id").unique(),
});

export const curatedEventRecords = sqliteTable("curated_event_records", {
  id: text("id").primaryKey(),
  submissionId: text("submission_id").notNull(),
  organizerOwnerId: text("organizer_owner_id"),
  hostRevision: text("host_revision"),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  venue: text("venue").notNull(),
  area: text("area").notNull(),
  startsAt: text("starts_at").notNull(),
  endsAt: text("ends_at").notNull(),
  vibe: text("vibe", { enum: ["Late night", "Day party", "Alté", "Amapiano"] }).notNull(),
  priceFromMinor: integer("price_from_minor").notNull(),
  capacity: integer("capacity").notNull().default(0),
  salesOpenAt: text("sales_open_at"),
  salesCloseAt: text("sales_close_at"),
  venueMapUrl: text("venue_map_url"),
  ageRestriction: text("age_restriction").notNull().default("18+"),
  lineup: text("lineup").notNull().default("Line-up to be announced"),
  eventState: text("event_state", { enum: ["on_sale", "sold_out", "cancelled", "postponed", "rescheduled"] }).notNull().default("on_sale"),
  rescheduledFrom: text("rescheduled_from"),
  removedAt: text("removed_at"),
  archivedAt: text("archived_at"),
  isTestEvent: integer("is_test_event", { mode: "boolean" }).notNull().default(false),
  scheduleLabel: text("schedule_label"),
  scheduleStatus: text("schedule_status", { enum: ["confirmed", "coming_soon", "end_pending"] }).notNull().default("confirmed"),
  isVerified: integer("is_verified", { mode: "boolean" }).notNull().default(false),
  dressCode: text("dress_code"),
  colourScheme: text("colour_scheme"),
  awarenessNote: text("awareness_note"),
  guestPerk: text("guest_perk"),
  imageUrl: text("image_url").notNull(),
  curationNote: text("curation_note").notNull(),
  tagline: text("tagline"),
  status: text("status", { enum: ["draft", "scheduled", "published", "unpublished"] }).notNull(),
  scheduledPublishAt: text("scheduled_publish_at"),
  publishedAt: text("published_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("curated_events_submission_unique").on(table.submissionId),
  uniqueIndex("curated_events_slug_unique").on(table.slug),
  uniqueIndex("curated_events_tagline_unique").on(sql`lower(trim(${table.tagline}))`),
  index("curated_events_publication_idx").on(table.status, table.scheduledPublishAt),
]);

export const eventTicketTiers = sqliteTable("event_ticket_tiers", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  priceMinor: integer("price_minor").notNull(),
  admissionsPerUnit: integer("admissions_per_unit").notNull().default(1),
  capacityAdmissions: integer("capacity_admissions").notNull(),
  maxUnitsPerOrder: integer("max_units_per_order").notNull().default(10),
  status: text("status", { enum: ["available", "sold_out", "hidden"] }).notNull().default("available"),
  salesOpenAt: text("sales_open_at"),
  salesCloseAt: text("sales_close_at"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("event_ticket_tiers_event_code_unique").on(table.eventSlug, table.code),
  index("event_ticket_tiers_event_idx").on(table.eventSlug, table.status, table.sortOrder),
]);

export const eventWaitlistEntries = sqliteTable("event_waitlist_entries", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  ticketTierId: text("ticket_tier_id"),
  normalizedEmail: text("normalized_email").notNull(),
  phone: text("phone"),
  status: text("status", { enum: ["waiting", "offered", "claimed", "expired", "cancelled"] }).notNull().default("waiting"),
  offerTokenHash: text("offer_token_hash"),
  offeredAt: text("offered_at"),
  offerExpiresAt: text("offer_expires_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("event_waitlist_active_email_unique").on(table.eventSlug, table.normalizedEmail),
  uniqueIndex("event_waitlist_offer_token_unique").on(table.offerTokenHash),
  index("event_waitlist_queue_idx").on(table.eventSlug, table.ticketTierId, table.status, table.createdAt),
]);

export const eventPromoterCodes = sqliteTable("event_promoter_codes", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  code: text("code").notNull(),
  label: text("label").notNull(),
  commissionBps: integer("commission_bps").notNull().default(0),
  portalTokenHash: text("portal_token_hash"),
  portalExpiresAt: text("portal_expires_at"),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
}, (table) => [
  uniqueIndex("event_promoter_codes_event_code_unique").on(table.eventSlug, table.code),
  index("event_promoter_codes_event_status_idx").on(table.eventSlug, table.status),
]);

export const paymentRecoveryEvents = sqliteTable("payment_recovery_events", {
  orderId: text("order_id").primaryKey(),
  providerStatus: text("provider_status").notNull(),
  deliveryStatus: text("delivery_status", { enum: ["queued", "sent", "failed", "suppressed"] }).notNull(),
  attemptedAt: text("attempted_at").notNull(),
  detail: text("detail"),
});

export const inventoryReservations = sqliteTable("inventory_reservations", {
  orderId: text("order_id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  ticketTierId: text("ticket_tier_id").notNull(),
  unitQuantity: integer("unit_quantity").notNull(),
  admissionCount: integer("admission_count").notNull(),
  status: text("status", { enum: ["held", "consumed", "released", "expired"] }).notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("inventory_reservations_capacity_idx").on(table.ticketTierId, table.status, table.expiresAt),
]);

export const paymentRefunds = sqliteTable("payment_refunds", {
  id: text("id").primaryKey(),
  orderId: text("order_id").notNull(),
  paystackRefundId: text("paystack_refund_id"),
  amountMinor: integer("amount_minor").notNull(),
  status: text("status", { enum: ["pending", "processing", "processed", "failed"] }).notNull(),
  reason: text("reason").notNull(),
  requestedBy: text("requested_by").notNull(),
  requestedAt: text("requested_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  failureReason: text("failure_reason"),
  ticketIdsJson: text("ticket_ids_json"),
  batchId: text("batch_id"),
  transitionId: text("transition_id"),
  previousOrderStatus: text("previous_order_status"),
}, (table) => [
  index("payment_refunds_order_idx").on(table.orderId, table.status),
  index("payment_refunds_batch_idx").on(table.batchId, table.status),
]);

export const paymentDisputes = sqliteTable("payment_disputes", {
  id: text("id").primaryKey(),
  orderId: text("order_id"),
  paystackDisputeId: text("paystack_dispute_id"),
  reference: text("reference").notNull(),
  eventType: text("event_type").notNull(),
  status: text("status").notNull(),
  category: text("category"),
  amountMinor: integer("amount_minor"),
  dueAt: text("due_at"),
  payloadJson: text("payload_json").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("payment_disputes_paystack_unique").on(table.paystackDisputeId),
  index("payment_disputes_reference_idx").on(table.reference, table.status),
]);

export const reconciliationRuns = sqliteTable("reconciliation_runs", {
  id: text("id").primaryKey(),
  periodStart: text("period_start").notNull(),
  periodEnd: text("period_end").notNull(),
  status: text("status", { enum: ["running", "completed", "failed"] }).notNull(),
  matchedCount: integer("matched_count").notNull().default(0),
  mismatchCount: integer("mismatch_count").notNull().default(0),
  missingCount: integer("missing_count").notNull().default(0),
  initiatedBy: text("initiated_by").notNull(),
  createdAt: text("created_at").notNull(),
  completedAt: text("completed_at"),
  error: text("error"),
}, (table) => [index("reconciliation_period_idx").on(table.periodStart, table.periodEnd)]);

export const reconciliationEntries = sqliteTable("reconciliation_entries", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  orderId: text("order_id"),
  reference: text("reference").notNull(),
  localStatus: text("local_status"),
  providerStatus: text("provider_status"),
  localAmountMinor: integer("local_amount_minor"),
  providerAmountMinor: integer("provider_amount_minor"),
  result: text("result", { enum: ["matched", "mismatch", "missing_local", "missing_provider"] }).notNull(),
  detail: text("detail"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("reconciliation_entries_run_idx").on(table.runId, table.result)]);

export const eventSettlements = sqliteTable("event_settlements", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  periodStart: text("period_start").notNull(),
  periodEnd: text("period_end").notNull(),
  grossMinor: integer("gross_minor").notNull(),
  bookingFeesMinor: integer("booking_fees_minor").notNull(),
  refundsMinor: integer("refunds_minor").notNull(),
  netTicketSalesMinor: integer("net_ticket_sales_minor").notNull(),
  currency: text("currency").notNull().default("GHS"),
  status: text("status", { enum: ["draft", "ready", "paid", "held"] }).notNull().default("draft"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("event_settlements_run_event_unique").on(table.runId, table.eventSlug),
  index("event_settlements_event_idx").on(table.eventSlug, table.periodEnd),
]);

export const attendeeRecoveryGrants = sqliteTable("attendee_recovery_grants", {
  id: text("id").primaryKey(),
  normalizedEmail: text("normalized_email").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  claimedSessionId: text("claimed_session_id"),
  createdAt: text("created_at").notNull(),
  requestedIpHash: text("requested_ip_hash"),
}, (table) => [
  uniqueIndex("attendee_recovery_token_unique").on(table.tokenHash),
  index("attendee_recovery_email_idx").on(table.normalizedEmail, table.expiresAt),
]);

export const deliveryEvents = sqliteTable("delivery_events", {
  id: text("id").primaryKey(),
  orderId: text("order_id"),
  recoveryGrantId: text("recovery_grant_id"),
  kind: text("kind", { enum: ["organizer_signup", "registration_access", "registration_update", "event_announcement", "room_host_post", "payment_confirmation", "ticket_recovery", "ticket_transfer", "waitlist_offer", "payment_recovery", "support_update", "operational_alert"] }).notNull(),
  recipient: text("recipient").notNull(),
  providerId: text("provider_id"),
  status: text("status", { enum: ["queued", "sent", "delivered", "delayed", "failed", "bounced", "complained", "suppressed", "sending", "uncertain"] }).notNull(),
  failureReason: text("failure_reason"),
  attemptCount: integer("attempt_count").notNull().default(0),
  nextAttemptAt: text("next_attempt_at"),
  providerEventAt: text("provider_event_at"),
  payloadJson: text("payload_json"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("delivery_events_order_idx").on(table.orderId, table.kind, table.createdAt),
  index("delivery_events_recipient_idx").on(table.recipient, table.createdAt),
]);

export const curationAuditEvents = sqliteTable("curation_audit_events", {
  id: text("id").primaryKey(),
  submissionId: text("submission_id").notNull(),
  action: text("action").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  note: text("note"),
  actor: text("actor").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [index("curation_audit_submission_idx").on(table.submissionId, table.createdAt)]);

export const staffAccounts = sqliteTable("staff_accounts", {
  id: text("id").primaryKey(),
  normalizedEmail: text("normalized_email").notNull(),
  displayName: text("display_name").notNull(),
  role: text("role", { enum: ["owner", "curator", "finance", "support", "organizer", "gate", "moderator"] }).notNull(),
  passwordHash: text("password_hash").notNull(),
  passwordSalt: text("password_salt").notNull(),
  passwordIterations: integer("password_iterations").notNull(),
  mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(true),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  failedLoginCount: integer("failed_login_count").notNull().default(0),
  lockedUntil: text("locked_until"),
  lastLoginAt: text("last_login_at"),
  passwordChangedAt: text("password_changed_at").notNull(),
  mfaRequired: integer("mfa_required", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("staff_accounts_email_unique").on(table.normalizedEmail),
  index("staff_accounts_role_status_idx").on(table.role, table.status),
]);

export const staffPasswordRecoveries = sqliteTable("staff_password_recoveries", {
  id: text("id").primaryKey(),
  targetEmailHash: text("target_email_hash"),
  accountId: text("account_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  accountUpdatedAt: text("account_updated_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  usedAt: text("used_at"),
  claimId: text("claim_id"),
}, (table) => [
  uniqueIndex("staff_password_recoveries_token_unique").on(table.tokenHash),
  index("staff_password_recoveries_account_idx").on(table.accountId),
]);

export const staffSessions = sqliteTable("staff_sessions", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  lastSeenAt: text("last_seen_at").notNull(),
  revokedAt: text("revoked_at"),
  ipHash: text("ip_hash"),
  userAgentHash: text("user_agent_hash"),
  deviceLabel: text("device_label"),
  mfaVerifiedAt: text("mfa_verified_at"),
}, (table) => [
  uniqueIndex("staff_sessions_token_unique").on(table.tokenHash),
  index("staff_sessions_account_idx").on(table.accountId, table.expiresAt),
]);

export const staffEventAssignments = sqliteTable("staff_event_assignments", {
  accountId: text("account_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  assignedBy: text("assigned_by").notNull(),
  assignedAt: text("assigned_at").notNull(),
}, (table) => [
  uniqueIndex("staff_event_assignments_unique").on(table.accountId, table.eventSlug),
  index("staff_event_assignments_event_idx").on(table.eventSlug, table.accountId),
]);

export const organizerRequests = sqliteTable("organizer_requests", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  requestedBy: text("requested_by").notNull(),
  kind: text("kind", { enum: ["cancel_event", "reschedule_event", "refund_order", "inventory_change", "other"] }).notNull(),
  orderId: text("order_id"),
  detail: text("detail").notNull(),
  status: text("status", { enum: ["open", "approved", "rejected", "completed"] }).notNull().default("open"),
  reviewedBy: text("reviewed_by"),
  reviewNote: text("review_note"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("organizer_requests_event_status_idx").on(table.eventSlug, table.status, table.createdAt)]);

export const attendeeEventDecisions = sqliteTable("attendee_event_decisions", {
  attendeeId: text("attendee_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  decision: text("decision", { enum: ["accepted_reschedule", "refund_requested"] }).notNull(),
  decidedAt: text("decided_at").notNull(),
}, (table) => [
  uniqueIndex("attendee_event_decisions_unique").on(table.attendeeId, table.eventSlug),
  index("attendee_event_decisions_event_idx").on(table.eventSlug, table.decision),
]);

export const supportCases = sqliteTable("support_cases", {
  id: text("id").primaryKey(),
  attendeeId: text("attendee_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  orderId: text("order_id"),
  kind: text("kind", { enum: ["general", "refund", "reschedule", "ticket", "entry"] }).notNull().default("general"),
  subject: text("subject").notNull(),
  status: text("status", { enum: ["open", "waiting_customer", "waiting_support", "resolved", "closed"] }).notNull().default("open"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("support_cases_attendee_idx").on(table.attendeeId, table.updatedAt),
  index("support_cases_queue_idx").on(table.status, table.updatedAt),
  index("support_cases_event_idx").on(table.eventSlug, table.status),
]);

export const supportMessages = sqliteTable("support_messages", {
  id: text("id").primaryKey(),
  caseId: text("case_id").notNull(),
  authorType: text("author_type", { enum: ["attendee", "staff", "system"] }).notNull(),
  authorId: text("author_id").notNull(),
  body: text("body").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [index("support_messages_case_idx").on(table.caseId, table.createdAt)]);

export const operationalAuditEvents = sqliteTable("operational_audit_events", {
  id: text("id").primaryKey(),
  actorAccountId: text("actor_account_id"),
  actorEmail: text("actor_email"),
  actorRole: text("actor_role"),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  outcome: text("outcome", { enum: ["success", "denied", "failed"] }).notNull(),
  detail: text("detail"),
  requestId: text("request_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("operational_audit_actor_idx").on(table.actorAccountId, table.createdAt),
  index("operational_audit_target_idx").on(table.targetType, table.targetId, table.createdAt),
]);

export const securityEvents = sqliteTable("security_events", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["login_failed", "login_locked", "turnstile_failed", "rate_limited", "access_denied", "runtime_error"] }).notNull(),
  subjectHash: text("subject_hash"),
  path: text("path").notNull(),
  requestId: text("request_id"),
  detail: text("detail"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("security_events_kind_idx").on(table.kind, table.createdAt)]);

export const systemAlerts = sqliteTable("system_alerts", {
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  severity: text("severity", { enum: ["warning", "critical"] }).notNull(),
  message: text("message").notNull(),
  detail: text("detail"),
  status: text("status", { enum: ["open", "acknowledged", "resolved"] }).notNull().default("open"),
  createdAt: text("created_at").notNull(),
  resolvedAt: text("resolved_at"),
  resolvedBy: text("resolved_by"),
}, (table) => [index("system_alerts_status_idx").on(table.status, table.createdAt)]);

export const staffPasskeys = sqliteTable("staff_passkeys", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  credentialId: text("credential_id").notNull(),
  publicKey: blob("public_key", { mode: "buffer" }).notNull(),
  counter: integer("counter").notNull().default(0),
  deviceType: text("device_type").notNull(),
  backedUp: integer("backed_up", { mode: "boolean" }).notNull().default(false),
  transportsJson: text("transports_json"),
  label: text("label").notNull().default("Passkey"),
  createdAt: text("created_at").notNull(),
  lastUsedAt: text("last_used_at"),
}, (table) => [
  uniqueIndex("staff_passkeys_credential_unique").on(table.credentialId),
  index("staff_passkeys_account_idx").on(table.accountId, table.createdAt),
]);

export const staffAuthChallenges = sqliteTable("staff_auth_challenges", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  purpose: text("purpose", { enum: ["registration", "authentication"] }).notNull(),
  challenge: text("challenge").notNull(),
  exchangeTokenHash: text("exchange_token_hash").notNull(),
  returnTo: text("return_to"),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("staff_auth_challenges_exchange_unique").on(table.exchangeTokenHash),
  index("staff_auth_challenges_account_idx").on(table.accountId, table.purpose, table.expiresAt),
]);

export const staffRecoveryCodes = sqliteTable("staff_recovery_codes", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  codeHash: text("code_hash").notNull(),
  createdAt: text("created_at").notNull(),
  usedAt: text("used_at"),
}, (table) => [index("staff_recovery_codes_account_idx").on(table.accountId, table.usedAt)]);

export const policyVersions = sqliteTable("policy_versions", {
  id: text("id").primaryKey(),
  policy: text("policy", { enum: ["purchase", "refund", "privacy", "community", "organizer"] }).notNull(),
  version: text("version").notNull(),
  title: text("title").notNull(),
  contentHash: text("content_hash").notNull(),
  effectiveAt: text("effective_at").notNull(),
  retiredAt: text("retired_at"),
}, (table) => [uniqueIndex("policy_versions_policy_version_unique").on(table.policy, table.version)]);

export const consentRecords = sqliteTable("consent_records", {
  id: text("id").primaryKey(),
  subjectType: text("subject_type", { enum: ["order", "organizer_submission", "attendee", "registration"] }).notNull(),
  subjectId: text("subject_id").notNull(),
  policy: text("policy").notNull(),
  version: text("version").notNull(),
  actorEmail: text("actor_email"),
  ipHash: text("ip_hash"),
  userAgentHash: text("user_agent_hash"),
  acceptedAt: text("accepted_at").notNull(),
}, (table) => [
  uniqueIndex("consent_records_subject_policy_unique").on(table.subjectType, table.subjectId, table.policy, table.version),
  index("consent_records_subject_idx").on(table.subjectType, table.subjectId, table.acceptedAt),
]);

export const approvalRequests = sqliteTable("approval_requests", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["event_cancellation", "mass_refund", "organizer_payout"] }).notNull(),
  eventSlug: text("event_slug"),
  targetId: text("target_id"),
  payloadJson: text("payload_json").notNull(),
  status: text("status", { enum: ["pending", "approved", "rejected", "executing", "completed", "failed"] }).notNull().default("pending"),
  requestedBy: text("requested_by").notNull(),
  requestedByEmail: text("requested_by_email").notNull(),
  requestedAt: text("requested_at").notNull(),
  decidedBy: text("decided_by"),
  decidedByEmail: text("decided_by_email"),
  decidedAt: text("decided_at"),
  decisionNote: text("decision_note"),
  completedAt: text("completed_at"),
  failureReason: text("failure_reason"),
}, (table) => [index("approval_requests_status_idx").on(table.status, table.requestedAt)]);

export const gateDevices = sqliteTable("gate_devices", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  gate: text("gate").notNull(),
  accountId: text("account_id").notNull(),
  accountEmail: text("account_email").notNull(),
  pendingOfflineScans: integer("pending_offline_scans").notNull().default(0),
  manifestGeneratedAt: text("manifest_generated_at"),
  lastSyncAt: text("last_sync_at"),
  lastSeenAt: text("last_seen_at").notNull(),
}, (table) => [index("gate_devices_event_idx").on(table.eventSlug, table.lastSeenAt)]);

export const operationalIncidents = sqliteTable("operational_incidents", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  severity: text("severity", { enum: ["info", "warning", "critical"] }).notNull(),
  title: text("title").notNull(),
  detail: text("detail").notNull(),
  status: text("status", { enum: ["open", "monitoring", "resolved"] }).notNull().default("open"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  resolvedAt: text("resolved_at"),
  resolvedBy: text("resolved_by"),
}, (table) => [index("operational_incidents_event_idx").on(table.eventSlug, table.status, table.createdAt)]);

export const eventReadinessChecks = sqliteTable("event_readiness_checks", {
  eventSlug: text("event_slug").notNull(),
  checkKey: text("check_key").notNull(),
  label: text("label").notNull(),
  status: text("status", { enum: ["pending", "passed", "blocked"] }).notNull().default("pending"),
  note: text("note"),
  checkedBy: text("checked_by"),
  checkedAt: text("checked_at"),
}, (table) => [uniqueIndex("event_readiness_checks_unique").on(table.eventSlug, table.checkKey)]);

export const productMetricsDaily = sqliteTable("product_metrics_daily", {
  day: text("day").notNull(),
  eventSlug: text("event_slug").notNull().default(""),
  metric: text("metric", { enum: [
    "event_view",
    "checkout_view",
    "checkout_started",
    "payment_attempted",
    "payment_confirmed",
    "payment_failed",
    "recovery_requested",
    "share_started",
    "pwa_prompt_shown",
    "pwa_install_accepted",
    "pwa_ios_guide_opened",
    "pwa_installed",
  ] }).notNull(),
  count: integer("count").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("product_metrics_daily_unique").on(table.day, table.eventSlug, table.metric),
  index("product_metrics_daily_event_idx").on(table.eventSlug, table.day),
]);

export const guestEntries = sqliteTable("guest_entries", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  guestName: text("guest_name").notNull(),
  guestEmail: text("guest_email"),
  guestPhone: text("guest_phone"),
  admissionCount: integer("admission_count").notNull().default(1),
  kind: text("kind", { enum: ["complimentary", "guest_list", "will_call"] }).notNull(),
  note: text("note"),
  status: text("status", { enum: ["expected", "checked_in", "cancelled"] }).notNull().default("expected"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  checkedInAt: text("checked_in_at"),
  checkedInBy: text("checked_in_by"),
}, (table) => [index("guest_entries_event_idx").on(table.eventSlug, table.status, table.guestName)]);

export const organizerPayoutAccounts = sqliteTable("organizer_payout_accounts", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  accountName: text("account_name").notNull(),
  recipientType: text("recipient_type", { enum: ["ghipss", "mobile_money"] }).notNull(),
  bankCode: text("bank_code").notNull(),
  accountNumberMasked: text("account_number_masked").notNull(),
  recipientCode: text("recipient_code").notNull(),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  verifiedAt: text("verified_at").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [index("organizer_payout_accounts_event_idx").on(table.eventSlug, table.status)]);

export const payoutTransfers = sqliteTable("payout_transfers", {
  id: text("id").primaryKey(),
  settlementId: text("settlement_id").notNull(),
  eventSlug: text("event_slug").notNull(),
  payoutAccountId: text("payout_account_id").notNull(),
  approvalRequestId: text("approval_request_id"),
  reference: text("reference").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  currency: text("currency").notNull().default("GHS"),
  status: text("status", { enum: ["pending_approval", "queued", "otp", "pending", "success", "failed", "reversed"] }).notNull(),
  providerTransferCode: text("provider_transfer_code"),
  failureReason: text("failure_reason"),
  initiatedBy: text("initiated_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  paidAt: text("paid_at"),
}, (table) => [
  uniqueIndex("payout_transfers_reference_unique").on(table.reference),
  index("payout_transfers_settlement_idx").on(table.settlementId),
  index("payout_transfers_event_idx").on(table.eventSlug, table.status),
]);

export const paymentAttempts = sqliteTable("payment_attempts", {
  keyHash: text("key_hash").primaryKey(),
  requestHash: text("request_hash").notNull(),
  orderId: text("order_id").notNull(),
  responseJson: text("response_json"),
  responseStatus: integer("response_status"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("payment_attempts_order_idx").on(table.orderId)]);

export const refundBatches = sqliteTable("refund_batches", {
  id: text("id").primaryKey(),
  eventSlug: text("event_slug").notNull(),
  approvalRequestId: text("approval_request_id"),
  reason: text("reason").notNull(),
  status: text("status", { enum: ["pending_approval", "queued", "processing", "completed", "completed_with_errors", "failed"] }).notNull(),
  totalOrders: integer("total_orders").notNull().default(0),
  processedOrders: integer("processed_orders").notNull().default(0),
  failedOrders: integer("failed_orders").notNull().default(0),
  requestedBy: text("requested_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  completedAt: text("completed_at"),
}, (table) => [index("refund_batches_status_idx").on(table.status, table.updatedAt)]);


export const eventRegistrationSettings = sqliteTable("event_registration_settings", {
  accepting: integer("accepting").notNull().default(1),
  closesAt: text("closes_at"),
  notifyHost: integer("notify_host").notNull().default(1),
  eventSlug: text("event_slug").primaryKey(),
  allowUndatedRsvp: integer("allow_undated_rsvp", { mode: "boolean" }).notNull().default(false),
  freeThenPaidLimit: integer("free_then_paid_limit").notNull().default(0),
  mode: text("mode", { enum: ["paid", "rsvp", "interest"] }).notNull().default("paid"),
  capacity: integer("capacity").notNull().default(0),
  maxPartySize: integer("max_party_size").notNull().default(1),
  approvalRequired: integer("approval_required", { mode: "boolean" }).notNull().default(false),
  roomAccess: integer("room_access", { mode: "boolean" }).notNull().default(false),
  updatedAt: text("updated_at").notNull(),
});
export const eventRegistrations = sqliteTable("event_registrations", {
  id: text("id").primaryKey(), eventSlug: text("event_slug").notNull(),
  normalizedEmail: text("normalized_email").notNull(), guestName: text("guest_name").notNull(),
  phone: text("phone").notNull().default(""), partySize: integer("party_size").notNull().default(1),
  kind: text("kind", { enum: ["rsvp", "interest"] }).notNull(),
  status: text("status", { enum: ["unverified", "interested", "requested", "waitlisted", "confirmed", "cancelled", "declined"] }).notNull(),
  announcementsOptIn: integer("announcements_opt_in").notNull().default(0),
  acquisitionSource: text("acquisition_source").notNull().default("untracked"),
  attendeeId: text("attendee_id"), orderId: text("order_id"), verifiedAt: text("verified_at"), deviceClaimedAt: text("device_claimed_at"),
  approvedAt: text("approved_at"), eventSignature: text("event_signature"),
  version: integer("version").notNull().default(0), notifiedVersion: integer("notified_version").notNull().default(0),
  createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(),
}, table => [uniqueIndex("registrations_event_email_unique").on(table.eventSlug, table.normalizedEmail),
  uniqueIndex("registrations_order_unique").on(table.orderId), index("registrations_queue_idx").on(table.eventSlug, table.status, table.createdAt), index("registrations_analytics_idx").on(table.eventSlug, table.kind, table.createdAt)]);
export const registrationAccessGrants = sqliteTable("registration_access_grants", {
  id: text("id").primaryKey(), registrationId: text("registration_id").notNull(),
  tokenHash: text("token_hash").notNull(), expiresAt: text("expires_at").notNull(),
  claimedSessionId: text("claimed_session_id"), createdAt: text("created_at").notNull(),
}, table => [uniqueIndex("registration_access_token_unique").on(table.tokenHash), index("registration_access_recent_idx").on(table.registrationId, table.createdAt)]);


export const eventAudienceContacts = sqliteTable("event_audience_contacts", {
  id: text("id").primaryKey(), eventSlug: text("event_slug").notNull(),
  email: text("email").notNull(), guestName: text("guest_name").notNull(), source: text("source").notNull(),
  consentedAt: text("consented_at"), unsubscribedAt: text("unsubscribed_at"),
  unsubscribeToken: text("unsubscribe_token").notNull(), confirmedAt: text("confirmed_at").notNull(),
}, table => [uniqueIndex("event_audience_email_unique").on(table.eventSlug, table.email), uniqueIndex("audience_unsubscribe_unique").on(table.unsubscribeToken)]);
export const eventAnnouncementCampaigns = sqliteTable("event_announcement_campaigns", {
  id: text("id").primaryKey(), eventSlug: text("event_slug").notNull(), subject: text("subject").notNull(), body: text("body").notNull(),
  status: text("status").notNull().default("queued"), createdBy: text("created_by").notNull(), createdAt: text("created_at").notNull(),
  recipientCount: integer("recipient_count").notNull().default(0), completedAt: text("completed_at"),
}, table => [index("announcement_queue_idx").on(table.status, table.createdAt)]);
export const eventAnnouncementRecipients = sqliteTable("event_announcement_recipients", {
  campaignId: text("campaign_id").notNull(), contactId: text("contact_id").notNull(), status: text("status").notNull().default("pending"),
  claimedAt: text("claimed_at"), deliveryId: text("delivery_id"),
}, table => [primaryKey({ columns: [table.campaignId, table.contactId] })]);
export const ownerActivityReads = sqliteTable("owner_activity_reads", {
  accountId: text("account_id").primaryKey(), seenAt: text("seen_at").notNull(),
});

export const organizerReportPreferences = sqliteTable("organizer_report_preferences", {
  accountId: text("account_id").primaryKey().notNull().references(() => staffAccounts.id, { onDelete:"cascade" }),
  enabled: integer("enabled").notNull().default(1), updatedAt:text("updated_at").notNull(),
});
export const organizerReportRollout = sqliteTable("organizer_report_rollout", {
  id:integer("id").primaryKey(), startedAt:text("started_at").notNull(),
});
export const organizerReports = sqliteTable("organizer_reports", {
  id:text("id").primaryKey().notNull(), accountId:text("account_id").notNull().references(() => staffAccounts.id, { onDelete:"cascade" }),
  kind:text("kind").notNull(),periodKey:text("period_key").notNull(),recipient:text("recipient").notNull(),
  eventSlugsJson:text("event_slugs_json").notNull(),createdAt:text("created_at").notNull(),expiresAt:text("expires_at").notNull(),
},table=>[uniqueIndex("organizer_reports_account_kind_period_unique").on(table.accountId,table.kind,table.periodKey),index("organizer_reports_account_created_idx").on(table.accountId,table.createdAt)]);

export const marketingContacts = sqliteTable("marketing_contacts", {
 email:text("email").primaryKey(),providerId:text("provider_id"),unsubscribed:integer("unsubscribed").notNull().default(0),reserved:integer("reserved").notNull().default(0),updatedAt:text("updated_at").notNull(),
});
export const marketingState = sqliteTable("marketing_state", {
 id:text("id").primaryKey(),status:text("status").notNull().default("checking"),contactCount:integer("contact_count").notNull().default(0),reservedCount:integer("reserved_count").notNull().default(0),checkedAt:text("checked_at"),error:text("error"),leaseToken:text("lease_token"),leaseUntil:text("lease_until"),
});
export const marketingCampaigns = sqliteTable("marketing_campaigns", {
 id:text("id").primaryKey(),eventSlug:text("event_slug").notNull(),subject:text("subject").notNull(),body:text("body").notNull(),template:text("template").notNull(),audience:text("audience").notNull(),scheduledAt:text("scheduled_at").notNull(),status:text("status").notNull().default("queued"),createdBy:text("created_by").notNull(),createdAt:text("created_at").notNull(),recipientCount:integer("recipient_count").notNull(),segmentId:text("segment_id"),broadcastId:text("broadcast_id"),html:text("html").notNull(),textBody:text("text_body").notNull(),error:text("error"),sentAt:text("sent_at"),metricsAt:text("metrics_at"),metricsJson:text("metrics_json").notNull().default("{}"),
},t=>[index("marketing_campaigns_status_schedule").on(t.status,t.scheduledAt),index("marketing_campaigns_event_created").on(t.eventSlug,t.createdAt)]);
export const marketingRecipients = sqliteTable("marketing_recipients", {
 campaignId:text("campaign_id").notNull(),contactId:text("contact_id").notNull(),status:text("status").notNull().default("pending"),
},t=>[primaryKey({columns:[t.campaignId,t.contactId]})]);

export const eventCoupons = sqliteTable("event_coupons", {
  id: text("id").primaryKey(), eventSlug: text("event_slug").notNull(), code: text("code").notNull(), ticketTierId: text("ticket_tier_id"),
  kind: text("kind", {enum:["percent","fixed"]}).notNull(), value: integer("value").notNull(), maxUses: integer("max_uses").notNull(),
  startsAt: text("starts_at").notNull(), expiresAt: text("expires_at").notNull(), status: text("status", {enum:["active","disabled"]}).notNull().default("active"),
  createdBy: text("created_by").notNull(), createdAt: text("created_at").notNull(),
}, t => [uniqueIndex("event_coupons_code").on(t.eventSlug,t.code),index("event_coupons_scope").on(t.eventSlug,t.status,t.expiresAt)]);
export const promoterPayments = sqliteTable("promoter_payments", {
  id: text("id").primaryKey(), promoterId: text("promoter_id").notNull(), amountMinor: integer("amount_minor").notNull(),
  reference: text("reference").notNull(), paidAt: text("paid_at").notNull(), recordedBy: text("recorded_by").notNull(),createdAt: text("created_at").notNull(),
}, t => [uniqueIndex("promoter_payment_reference").on(t.promoterId,t.reference),index("promoter_payments_scope").on(t.promoterId,t.paidAt)]);
export const organizerTeamInvites = sqliteTable("organizer_team_invites", {
  id: text("id").primaryKey(), eventSlug: text("event_slug").notNull(), accountId: text("account_id").notNull(), accountEmail: text("account_email").notNull(),
  role: text("role", {enum:["organizer","gate"]}).notNull(), tokenHash: text("token_hash").notNull().unique(),invitedBy: text("invited_by").notNull(),
  createdAt: text("created_at").notNull(),expiresAt: text("expires_at").notNull(),usedAt: text("used_at"),revokedAt: text("revoked_at"),claimId: text("claim_id"),
}, t => [index("organizer_team_scope").on(t.eventSlug,t.accountId,t.createdAt)]);
export const organizerMutations = sqliteTable("organizer_mutations", {
  id: text("id").primaryKey(),actorId: text("actor_id").notNull(),eventSlug: text("event_slug").notNull(),kind: text("kind").notNull(),
  payloadHash: text("payload_hash").notNull(),resultId: text("result_id").notNull(),createdAt: text("created_at").notNull(),
});

export const analyticsBaseline = sqliteTable("analytics_baseline", {
  id: integer("id").primaryKey(), resetKey: text("reset_key").notNull().unique(), startedAt: text("started_at").notNull(),
});
export const roomAnnouncementDeliveries = sqliteTable("room_announcement_deliveries", {
  id: text("id").primaryKey(), attendeeId: text("attendee_id").notNull(), eventSlug: text("event_slug").notNull(), senderId: text("sender_id").notNull(),
  payloadJson: text("payload_json").notNull(), status: text("status").notNull().default("pending"), attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: text("next_attempt_at").notNull(), leaseToken: text("lease_token"), leaseUntil: text("lease_until"), createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(),
}, table => [index("room_announcement_pending_idx").on(table.status, table.nextAttemptAt)]);

export const backgroundJobHealth = sqliteTable("background_job_health", {
  jobKey: text("job_key").primaryKey().notNull(), runId: text("run_id").notNull(), startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"), lastSuccessAt: text("last_success_at"), lastFailureAt: text("last_failure_at"), failureCount: integer("failure_count").notNull().default(0),
});

export const providerOperationRecords = sqliteTable("provider_operation_records", {
  id: text("id").primaryKey(), orderId: text("order_id").notNull().references(() => orders.id),
  provider: text("provider", { enum: ["paystack", "seevplus"] }).notNull(),
  kind: text("kind", { enum: ["refund", "settlement"] }).notNull(), status: text("status", { enum: ["pending", "completed", "closed_unpaid"] }).notNull(),
  version: integer("version").notNull(), caseReference: text("case_reference").notNull(), amountMinor: integer("amount_minor"), currency: text("currency").notNull(), evidenceAt: text("evidence_at"),
  recordedBy: text("recorded_by").notNull(), recordedAt: text("recorded_at").notNull(),
}, table => [
  uniqueIndex("provider_operation_version_unique").on(table.orderId, table.kind, table.version),
  index("provider_operation_order_idx").on(table.orderId, table.kind, table.recordedAt),
  check("provider_operation_provider", sql`${table.provider} IN ('paystack','seevplus')`),
  check("provider_operation_kind", sql`${table.kind} IN ('refund','settlement')`),
  check("provider_operation_status", sql`${table.status} IN ('pending','completed','closed_unpaid')`),
  check("provider_operation_version", sql`${table.version} > 0`),
  check("provider_operation_amount", sql`(${table.kind}='refund' AND ${table.amountMinor} IS NOT NULL AND ${table.amountMinor}>0) OR (${table.kind}='settlement' AND ${table.amountMinor} IS NULL)`),
  check("provider_operation_evidence", sql`(${table.status}='completed' AND ${table.evidenceAt} IS NOT NULL) OR (${table.status} IN ('pending','closed_unpaid') AND ${table.evidenceAt} IS NULL)`),
  check("provider_operation_unpaid", sql`${table.status}<>'closed_unpaid' OR ${table.kind}='refund'`),
]);

export const platformAnnouncementSubscriptions = sqliteTable("platform_announcement_subscriptions", {
  email: text("email").primaryKey().notNull(),
  status: text("status", { enum: ["pending", "subscribed", "unsubscribed"] }).notNull(),
  consentVersion: text("consent_version").notNull(), consentedAt: text("consented_at"), verifiedAt: text("verified_at"), unsubscribedAt: text("unsubscribed_at"),
  source: text("source", { enum: ["rsvp", "checkout", "preferences", "unsubscribe"] }).notNull(), sourceId: text("source_id").notNull(),
  revision: integer("revision").notNull().default(1), createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(),
}, table => [
  index("platform_announcement_status_idx").on(table.status, table.email),
  check("platform_announcement_status", sql`${table.status} IN ('pending','subscribed','unsubscribed')`),
  check("platform_announcement_source", sql`${table.source} IN ('rsvp','checkout','preferences','unsubscribe')`),
  check("platform_announcement_revision", sql`${table.revision} > 0`),
]);

export const platformAnnouncementChoices = sqliteTable("platform_announcement_choices", {
  id: text("id").primaryKey().notNull(), email: text("email").notNull(),
  source: text("source", { enum: ["rsvp", "checkout", "preferences", "unsubscribe", "verification"] }).notNull(), sourceId: text("source_id").notNull(),
  optedIn: integer("opted_in").notNull(), verifiedEmail: integer("verified_email").notNull(),
  consentVersion: text("consent_version").notNull(), createdAt: text("created_at").notNull(),
}, table => [
  uniqueIndex("platform_announcement_choices_source_unique").on(table.source, table.sourceId),
  index("platform_announcement_choices_email_idx").on(table.email, table.createdAt),
  check("platform_announcement_choice_source", sql`${table.source} IN ('rsvp','checkout','preferences','unsubscribe','verification')`),
  check("platform_announcement_choice_opted_in", sql`${table.optedIn} IN (0,1)`),
  check("platform_announcement_choice_verified_email", sql`${table.verifiedEmail} IN (0,1)`),
]);

export const platformAnnouncementUnsubscribeTokens = sqliteTable("platform_announcement_unsubscribe_tokens", {
  tokenHash: text("token_hash").primaryKey().notNull(), email: text("email").notNull(),
  subscriptionRevision: integer("subscription_revision").notNull(), createdAt: text("created_at").notNull(),
}, table => [index("platform_announcement_tokens_email_idx").on(table.email, table.subscriptionRevision)]);

export const platformAnnouncementVerifications = sqliteTable("platform_announcement_verifications", {
  grantType: text("grant_type", { enum: ["recovery", "registration"] }).notNull(), grantId: text("grant_id").notNull(),
  email: text("email").notNull(), subscriptionRevision: integer("subscription_revision").notNull(),
  source: text("source").notNull(), sourceId: text("source_id").notNull(), createdAt: text("created_at").notNull(), consumedAt: text("consumed_at"),
}, table => [
  primaryKey({columns:[table.grantType,table.grantId]}),
  check("platform_announcement_verification_grant_type", sql`${table.grantType} IN ('recovery','registration')`),
]);

export const organizerPushSubscriptions = sqliteTable('organizer_push_subscriptions', {
  consentId: text('consent_id').notNull(),
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => staffAccounts.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().references(() => staffSessions.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  revokedAt: text('revoked_at'),
}, table => [index('organizer_push_account').on(table.accountId, table.revokedAt)]);

export const organizerRsvpPushDeliveries = sqliteTable('organizer_rsvp_push_deliveries', {
  id: text('id').primaryKey(),
  subscriptionVersion: text('subscription_version').notNull(),
  registrationId: text('registration_id').notNull().references(() => eventRegistrations.id, { onDelete: 'cascade' }),
  subscriptionId: text('subscription_id').notNull().references(() => organizerPushSubscriptions.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull().references(() => staffAccounts.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
  attempts: integer('attempts').notNull().default(0),
  leaseUntil: text('lease_until'),
  claim: text('claim'),
  completedAt: text('completed_at'),
  outcome: text('outcome'),
}, table => [
  uniqueIndex('organizer_rsvp_push_device').on(table.registrationId, table.subscriptionId),
  index('organizer_rsvp_push_pending').on(table.completedAt, table.leaseUntil, table.createdAt),
]);

export const organizerPurchasePushDeliveries = sqliteTable('organizer_purchase_push_deliveries', {
  id: text('id').primaryKey(),
  subscriptionVersion: text('subscription_version').notNull(),
  orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  subscriptionId: text('subscription_id').notNull().references(() => organizerPushSubscriptions.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull().references(() => staffAccounts.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
  attempts: integer('attempts').notNull().default(0),
  leaseUntil: text('lease_until'),
  claim: text('claim'),
  completedAt: text('completed_at'),
  outcome: text('outcome'),
}, table => [
  uniqueIndex('organizer_purchase_push_device').on(table.orderId, table.subscriptionId),
  index('organizer_purchase_push_pending').on(table.completedAt, table.leaseUntil, table.createdAt),
]);

export const roomHostFirstPosts = sqliteTable("room_host_first_posts", {
  eventSlug:text("event_slug").notNull(), hostAccountId:text("host_account_id").notNull(), messageId:text("message_id").notNull().unique(),
  senderAttendeeId:text("sender_attendee_id").notNull(), createdAt:text("created_at").notNull(), fanoutAt:text("fanout_at"), cancelledAt:text("cancelled_at"),
}, t=>[primaryKey({columns:[t.eventSlug,t.hostAccountId]}), index("room_host_first_posts_message_idx").on(t.messageId)]);

export const eventHostPassInvitations = sqliteTable('event_host_pass_invitations', {
 id:text('id').primaryKey(),eventSlug:text('event_slug').notNull(),hostAccountId:text('host_account_id').notNull(),
 recipientEmail:text('recipient_email').notNull(),ticketId:text('ticket_id').notNull(),provisionNonce:text('provision_nonce').notNull(),
 createdBy:text('created_by').notNull(),createdAt:text('created_at').notNull(),reused:integer('reused').notNull(),state:text('state').notNull().default('provisioned'),
 tokenHash:text('token_hash').unique(),expiresAt:text('expires_at'),usedAt:text('used_at'),claimedSessionId:text('claimed_session_id'),deliveryId:text('delivery_id'),
},t=>[uniqueIndex('event_host_pass_scope_unique').on(t.eventSlug,t.hostAccountId)]);

// Standalone, campaign-specific early access. No attendee account is created.
export const yorkewayEarlyAccess = sqliteTable("yorkeway_early_access", {
  email: text("email").primaryKey(), id: text("id").notNull().unique(), guestName: text("guest_name").notNull(),
  status: text("status").notNull().default("subscribed"),
  consentVersion: text("consent_version").notNull(), consentText: text("consent_text").notNull(),
  consentedAt: text("consented_at").notNull(), withdrawalHash: text("withdrawal_hash").notNull().unique(), withdrawnAt: text("withdrawn_at"),
});

// Dormant additive installment ledger; payment runtime integration is gated.
export const installmentPlans = sqliteTable('installment_plans', {
  orderId: text('order_id').primaryKey().references(() => orders.id),
  buyerEmail: text('buyer_email').notNull(),
  provider: text('provider').notNull(),
  environment: text('environment').notNull(),
  settlementSnapshotJson: text('settlement_snapshot_json').notNull(),
  currency: text('currency').notNull(),
  totalMinor: integer('total_minor').notNull(),
  stepMinor: integer('step_minor').notNull(),
  createdAt: text('created_at').notNull(),
});
export const installmentCharges = sqliteTable('installment_charges', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().references(() => installmentPlans.orderId),
  idempotencyHash: text('idempotency_hash').notNull().unique(),
  requestHash: text('request_hash').notNull(),
  amountMinor: integer('amount_minor').notNull(),
  providerReference: text('provider_reference'),
  providerTransactionId: text('provider_transaction_id'),
  state: text('state',{enum:['pending','confirmed','closed_unpaid','review']}).notNull(),
  createdAt: text('created_at').notNull(),
  confirmedAt: text('confirmed_at'),
}, (table) => [
  index('installment_booking_history').on(table.orderId,table.state,table.createdAt),
  uniqueIndex('installment_one_unresolved').on(table.orderId).where(sql`${table.state} IN ('pending','review')`),
  uniqueIndex('installment_provider_reference').on(table.providerReference).where(sql`${table.providerReference} IS NOT NULL`),
  uniqueIndex('installment_provider_transaction').on(table.providerTransactionId).where(sql`${table.providerTransactionId} IS NOT NULL`),
]);
export const installmentCheckoutSessions = sqliteTable('installment_checkout_sessions', {
  chargeId:text('charge_id').primaryKey().references(()=>installmentCharges.id),
  requestJson:text('request_json').notNull(),
  checkoutUrl:text('checkout_url'),
  createdAt:text('created_at').notNull(),
  checkedAt:text('checked_at'),
  leaseUntil:text('lease_until'),
  lastError:text('last_error'),
});

export const seevTableCompletionProofs = sqliteTable('seev_table_completion_proofs', {
  chargeId: text('charge_id').primaryKey().notNull().references(() => installmentCharges.id),
  providerReference: text('provider_reference').notNull(),
  completedAtMs: integer('completed_at_ms').notNull(),
  conflicted: integer('conflicted').notNull().default(0),
}, (table) => [
  check('seev_table_completion_ms', sql`typeof(${table.completedAtMs})='integer' AND ${table.completedAtMs}>=0`),
  check('seev_table_completion_conflict', sql`${table.conflicted} IN (0,1)`),
]);

export const installmentReviewRefunds = sqliteTable('installment_review_refunds', {
  id: text('id').primaryKey().notNull(),
  chargeId: text('charge_id').notNull().references(() => installmentCharges.id),
  caseReference: text('case_reference').notNull(),
  amountMinor: integer('amount_minor').notNull(),
  evidenceAt: text('evidence_at').notNull(),
  recordedAt: text('recorded_at').notNull(),
}, (table) => [
  index('installment_review_refund_charge').on(table.chargeId),
  uniqueIndex('installment_review_refund_reference').on(sql`${table.caseReference} COLLATE NOCASE`),
  check('installment_review_refund_amount_check', sql`typeof(${table.amountMinor})='integer' AND ${table.amountMinor}>0`),
]);

export const eventInstallmentSettings = sqliteTable('event_installment_settings', {
  eventSlug: text('event_slug').primaryKey().references(() => curatedEventRecords.slug),
  enabled: integer('enabled').notNull().default(0),
  stepMinor: integer('step_minor').notNull(),
  provider: text('provider').notNull().default('seevplus'),
  updatedAt: text('updated_at').notNull(),
});
