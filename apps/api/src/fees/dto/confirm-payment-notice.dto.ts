import { IsInt, IsPositive, IsUUID, Max } from "class-validator";
import { MAX_PAYMENT_KOBO } from "@scholametric/shared";

// POST /fees/payment-notices/:id/confirm (SPEC_V0.10.md §4/§5, v0.10
// step 3c plan items 1-3) — amountKobo is the amount the Bursar reads
// off the bank statement, which may differ from the notice's own claim
// (both stay on record — SPEC_V0.10.md §4). No method/reference/entryDate
// fields: the created payment is always BANK_TRANSFER, its reference is
// always the notice's own bankReference, and its entryDate is always the
// notice's own transferDate (FeesService.confirmPaymentNotice). No
// studentId either — resolved from the notice itself, under its own row
// lock, never from a request field. idempotencyKey is required, same
// reasoning as CreatePaymentDto's: a retry with the SAME key replays
// (201 + Idempotent-Replayed), a DIFFERENT/absent key against an
// already-decided notice, or this key already used elsewhere, is a 409.
export class ConfirmPaymentNoticeDto {
  @IsInt()
  @IsPositive()
  @Max(MAX_PAYMENT_KOBO, { message: `Amount cannot exceed ${MAX_PAYMENT_KOBO} kobo.` })
  amountKobo!: number;

  @IsUUID()
  idempotencyKey!: string;
}
