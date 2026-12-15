import { SetMetadata } from "@nestjs/common";

export const AUDIT_KEY = "audit";

export interface AuditMetadata {
  entityType: string;
  action: string;
}

/**
 * Marks a mutation handler for automatic audit_logs writes (SPEC_V0.1.md §1).
 * AuditInterceptor no-ops on any route without this — auth and schools/CRUD
 * are deliberately left undecorated (see docs/DECISIONS.md).
 */
export const Audit = (entityType: string, action: string) =>
  SetMetadata(AUDIT_KEY, { entityType, action } satisfies AuditMetadata);

// v0.10 step 3a — an idempotent write (payment, and refund in Step 3b)
// that replays an EXISTING entry (same idempotencyKey, same body) must
// write no second audit_logs row: nothing new actually happened. A
// symbol key is invisible to JSON.stringify/res.json, so a service can
// tag its response with this without the client ever seeing it, and
// without touching the shape of any OTHER @Audit()-decorated route's
// response (every other route's response simply never sets this key).
export const SKIP_AUDIT = Symbol("skipAudit");
