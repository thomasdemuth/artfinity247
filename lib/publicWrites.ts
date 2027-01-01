// Which database writes change what visitors see. Pure rules, no imports (tested in lib/publicCache.test.mjs).
// lib/prisma.ts asks changesPublicPages() about every write and refreshes the public pages when it says yes, so no
// route has to remember to do it. Every model in prisma/schema.prisma must be in exactly one of the two lists below
// (a test fails otherwise). When unsure, list it as public: the only cost is a few extra queries.

/**
 * Models the public pages read. The array lists fields no public page shows: an update that only touches those
 * (a login, a link click, a tracking number) leaves the cached pages alone.
 */
export const PUBLIC_MODELS: Record<string, string[]> = {
  Artist: [
    "password", "phone", "sessionVersion", "termsAcceptedAt", "emailVerifiedAt", "emailVerifyToken", "onboardedAt", "goals",
    "adminRole", "adminNotify", "totpSecret", "totpEnabledAt", "totpLastStep", "totpRecovery",
    "stripeAccountId", "stripePayoutsEnabled", "stripeCustomerId", "referralCode", "referredById", "billing",
    "verificationEvidence", "verificationNote", "verificationRequestedAt", "suspendedReason", "socialFeature",
  ],
  Artwork: ["flaggedReason", "flaggedBy", "imageHash", "imageEdits", "ownershipConfirmedAt"],
  ArtistLink: ["clicks"],
  Collection: [],
  CollectionItem: [],
  Follower: [],
  // Prints sold, editions left and medals count paid orders. Shipping and email bookkeeping doesn't change them.
  Order: [
    "shippingName", "shippingAddress", "receiptSentAt", "shippingStatus", "sentToPrinter", "printerSentAt", "printerRef",
    "trackingCarrier", "trackingNumber", "shippedAt", "deliveredAt", "adminNotificationSentAt", "artistNotificationsSentAt",
  ],
  OrderItem: [],
  QrCode: ["label", "design", "discountPct"],
  Review: [],
  StudioEvent: [],
  Venue: [],
};

/** Models no cached page may read: personal, sensitive, or only used live. lib/prisma.ts refuses reads of these inside publicCache(). */
export const PRIVATE_MODELS: readonly string[] = [
  "AdminAction", "AdminAlert", "AdminInvite", "AdminNote", "ArtReport", "CodePrint", "CodePrintOrder", "Collector", "EmailTemplate",
  "Hanging", "JobRun", "Message", "Newsletter", "OAuthAccount", "PageView", "PasswordResetToken", "Payout", "Place", "PrintQueueItem",
  "QrPrintLog", "RateLimit", "Refund", "ScanBooking", "ScanBookingItem", "ScanEvent", "ScanWaitlist", "SocialAccount", "SocialPost",
  "WishlistItem",
];

const WRITE = /^(create|update|upsert|delete)/;

/** True when this Prisma call can change a public page. */
export function changesPublicPages(model: string | undefined, operation: string, args?: unknown): boolean {
  if (!model || !WRITE.test(operation)) return false;
  if (PRIVATE_MODELS.includes(model)) return false;
  const unseen = PUBLIC_MODELS[model];
  if (!unseen?.length || !operation.startsWith("update")) return true;
  const data = (args as { data?: unknown } | undefined)?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return true;
  const fields = Object.entries(data).filter(([, v]) => v !== undefined).map(([k]) => k);
  return fields.some((f) => !unseen.includes(f));
}
