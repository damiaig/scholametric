import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

function isUniqueConstraintError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** Translates a Prisma unique-constraint violation into a 409 with a readable message; rethrows anything else. */
export function throwIfUniqueConstraint(error: unknown, message: string): never {
  if (isUniqueConstraintError(error)) {
    throw new ConflictException(message);
  }
  throw error;
}

function isForeignKeyConstraintError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003";
}

// v0.10 step 2 (SPEC_V0.10.md §4) — a fee schedule item that a CHARGE
// references can never be deleted (onDelete: Restrict on
// LedgerEntry.scheduleItem). Translates the resulting P2003 into a
// readable 409 instead of a raw 500; rethrows anything else.
export function throwIfForeignKeyConstraint(error: unknown, message: string): never {
  if (isForeignKeyConstraintError(error)) {
    throw new ConflictException(message);
  }
  throw error;
}
