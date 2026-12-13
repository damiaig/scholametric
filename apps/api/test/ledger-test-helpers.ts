import { PrismaService } from "../src/prisma/prisma.service";

// v0.10 step 2 review item 5 — TEST-ONLY. Never imported from src/.
//
// ledger_entries' append-only triggers (row-level BEFORE UPDATE OR DELETE,
// AND statement-level BEFORE TRUNCATE — review round 2 added the second
// one; TRUNCATE is NOT an escape hatch, it is blocked identically to
// DELETE) reject an ordinary `prisma.ledgerEntry.deleteMany(...)` the same
// way every other spec file's own teardown cleans up audit_logs — that
// pattern works for audit_logs because DELETE is simply unused there (no
// DB-level block), but it's exactly the operation these triggers exist to
// stop. `SET LOCAL session_replication_role = replica` disables ordinary
// (non-"ENABLE ALWAYS") triggers for the rest of THIS ONE transaction
// only — a scoped, test-connection-local bypass, not a standing hole in
// the table's append-only guarantee. Used here (rather than some other
// mechanism) because teardown needs to delete a SCOPED subset of rows
// (specific student ids), not the whole table. Call this BEFORE deleting
// any parent row (student, fee_schedule_item) that a kept charge might
// still reference — FK RESTRICT on those blocks their delete while a
// ledger_entries row points at them.
export async function deleteLedgerEntriesForStudents(prisma: PrismaService, studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
    await tx.ledgerEntry.deleteMany({ where: { studentId: { in: studentIds } } });
  });
}
