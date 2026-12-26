import { ConflictException } from "@nestjs/common";
import { LedgerEntryType, PaymentMethod } from "@prisma/client";
import { FeesService } from "./fees.service";
import { CreatePaymentDto } from "./dto/create-payment.dto";
import { CreateAdjustmentDto } from "./dto/create-adjustment.dto";
import { CreateRefundDto } from "./dto/create-refund.dto";

// v0.10 step 6a review round, item 1 — deterministic unit tests (no DB,
// no HTTP) for the entryDate-on-replay fix, same construction pattern as
// fees-reports.service.spec.ts's makeService(): a stub standing in for
// PrismaService/TenantContext, never actually called by these three
// pure comparison functions. The bug this guards against (a replay
// spanning Africa/Lagos midnight getting a false "different payload"
// 409, because the caller used to compare against a freshly-recomputed
// schoolToday() instead of the original request's own entryDate) depends
// on wall-clock timing a live e2e run cannot deterministically control —
// these reach the PRIVATE resolve*Replay methods directly with a fixed
// stored date instead.
function makeService(): FeesService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new FeesService({} as any, {} as any);
}

const STUDENT_ID = "22222222-2222-2222-2222-222222222222";
const TERM_ID = "33333333-3333-3333-3333-333333333333";
const STORED_ENTRY_DATE = new Date("2026-01-01T00:00:00Z"); // "yesterday"
const DIFFERENT_EXPLICIT_DATE = "2026-01-02";

function baseEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    schoolId: "00000000-0000-0000-0000-00000000aaaa",
    studentId: STUDENT_ID,
    termId: TERM_ID,
    type: LedgerEntryType.PAYMENT,
    amountKobo: 500_00,
    description: null,
    scheduleItemId: null,
    reversesEntryId: null,
    reason: null,
    entryDate: STORED_ENTRY_DATE,
    recordedByUserId: "44444444-4444-4444-4444-444444444444",
    createdAt: new Date("2026-01-01T08:00:00Z"),
    updatedAt: new Date("2026-01-01T08:00:00Z"),
    idempotencyKey: "55555555-5555-5555-5555-555555555555",
    method: PaymentMethod.CASH,
    receiptNumber: 1,
    reference: null,
    refundNumber: null,
    ...overrides,
  };
}

describe("resolvePaymentReplay — entryDate comparison (v0.10 step 6a review round)", () => {
  it("omitted entryDate in the replay request: replays OK regardless of the stored (yesterday's) date", () => {
    const service = makeService();
    const existing = baseEntry({ type: LedgerEntryType.PAYMENT, amountKobo: 500_00, method: PaymentMethod.CASH, reference: null });
    const dto = { amountKobo: 500_00, method: PaymentMethod.CASH, idempotencyKey: "k" } as CreatePaymentDto;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = (service as unknown as any).resolvePaymentReplay(existing, STUDENT_ID, dto);
    expect(result.replayed).toBe(true);
  });

  it("an explicit entryDate that genuinely differs from the stored row still 409s", () => {
    const service = makeService();
    const existing = baseEntry({ type: LedgerEntryType.PAYMENT, amountKobo: 500_00, method: PaymentMethod.CASH, reference: null });
    const dto = { amountKobo: 500_00, method: PaymentMethod.CASH, idempotencyKey: "k", entryDate: DIFFERENT_EXPLICIT_DATE } as CreatePaymentDto;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => (service as unknown as any).resolvePaymentReplay(existing, STUDENT_ID, dto)).toThrow(ConflictException);
  });
});

describe("resolveAdjustmentReplay — entryDate comparison (v0.10 step 6a review round)", () => {
  it("omitted entryDate in the replay request: replays OK regardless of the stored (yesterday's) date", () => {
    const service = makeService();
    const existing = baseEntry({ type: LedgerEntryType.ADJUSTMENT, amountKobo: 300_00, reason: "PTA discount" });
    const dto = { termId: TERM_ID, amountKobo: 300_00, reason: "PTA discount", idempotencyKey: "k" } as CreateAdjustmentDto;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = (service as unknown as any).resolveAdjustmentReplay(existing, STUDENT_ID, dto);
    expect(result.replayed).toBe(true);
  });

  it("an explicit entryDate that genuinely differs from the stored row still 409s", () => {
    const service = makeService();
    const existing = baseEntry({ type: LedgerEntryType.ADJUSTMENT, amountKobo: 300_00, reason: "PTA discount" });
    const dto = {
      termId: TERM_ID,
      amountKobo: 300_00,
      reason: "PTA discount",
      idempotencyKey: "k",
      entryDate: DIFFERENT_EXPLICIT_DATE,
    } as CreateAdjustmentDto;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => (service as unknown as any).resolveAdjustmentReplay(existing, STUDENT_ID, dto)).toThrow(ConflictException);
  });
});

describe("resolveRefundReplay — entryDate comparison (v0.10 step 6a review round)", () => {
  it("omitted entryDate in the replay request: replays OK regardless of the stored (yesterday's) date", () => {
    const service = makeService();
    const existing = baseEntry({ type: LedgerEntryType.REFUND, amountKobo: 200_00, method: PaymentMethod.CASH, reference: "trx-1", reason: "Overpaid" });
    const dto = { amountKobo: 200_00, method: PaymentMethod.CASH, reference: "trx-1", reason: "Overpaid", idempotencyKey: "k" } as CreateRefundDto;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = (service as unknown as any).resolveRefundReplay(existing, STUDENT_ID, dto);
    expect(result.replayed).toBe(true);
  });

  it("an explicit entryDate that genuinely differs from the stored row still 409s", () => {
    const service = makeService();
    const existing = baseEntry({ type: LedgerEntryType.REFUND, amountKobo: 200_00, method: PaymentMethod.CASH, reference: "trx-1", reason: "Overpaid" });
    const dto = {
      amountKobo: 200_00,
      method: PaymentMethod.CASH,
      reference: "trx-1",
      reason: "Overpaid",
      idempotencyKey: "k",
      entryDate: DIFFERENT_EXPLICIT_DATE,
    } as CreateRefundDto;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => (service as unknown as any).resolveRefundReplay(existing, STUDENT_ID, dto)).toThrow(ConflictException);
  });
});
