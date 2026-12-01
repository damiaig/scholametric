import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { StrictMode, type ReactNode } from "react";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { EntryParams } from "./score-entry-track";
import type { EvaluationScoresResponse, ExamScoresResponse } from "@scholametric/shared";
import { createTestQueryClient } from "../../test/render-with-providers";
import { useScoreEntrySaveQueue } from "./use-score-entry-save-queue";
import { authStore } from "../../lib/auth-store";

interface MockResponse {
  status: number;
  body?: unknown;
}

function mockFetchSequence(responses: MockResponse[]) {
  let call = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      // A real fetch always yields to a real I/O tick before resolving —
      // without this, a purely-microtask-resolving mock can starve this
      // hook's own retry recursion (attemptFlush's "stranded during
      // flight" check) of the macrotask boundary React needs to flush
      // stateRef's effect between attempts, turning a normal retry into
      // a true infinite loop that doesn't even respect Vitest's own
      // testTimeout (found the hard way while writing this test).
      await new Promise((resolve) => setTimeout(resolve, 5));
      const response = responses[Math.min(call++, responses.length - 1)];
      return {
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        json: async () => response.body,
      } as Response;
    }),
  );
}

beforeEach(() => {
  authStore.setTokens({ accessToken: "test-access-token" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.clear();
});

const PARAMS = { classArmId: "arm-1", subjectId: "subj-1", evaluationId: "eval-1", termId: "term-1" };

const GRID: EvaluationScoresResponse = {
  classArmId: PARAMS.classArmId,
  subjectId: PARAMS.subjectId,
  evaluationId: PARAMS.evaluationId,
  termId: PARAMS.termId,
  evaluationStatus: "DRAFT",
  termClosed: false,
  locked: false,
  unlockReason: null,
  rows: [
    { studentId: "s1", firstName: "A", lastName: "One", admissionNumber: "A1", rawScore: null, isAbsent: false },
    { studentId: "s2", firstName: "B", lastName: "Two", admissionNumber: "A2", rawScore: null, isAbsent: false },
  ],
};

function renderSaveQueue(grid: EvaluationScoresResponse = GRID) {
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => useScoreEntrySaveQueue(PARAMS, grid, { debounceMs: 10, maxWaitMs: 10, errorRetryMs: 30 }),
    { wrapper },
  );
}

// v0.9.1 (docs/DECISIONS.md) — unlike renderSaveQueue above (fixed grid,
// used by the 409-handling suite), these SYNC_LOCKS tests need to push a
// NEW grid/params into an already-mounted hook (no remount) to prove the
// grid tracks the server without a reload — exactly what the v0.9 walk
// found missing. `initialProps` + `rerender({ grid, params })` is
// react-testing-library's own mechanism for that.
//
// Timing is deliberately huge (not the short debounce the 409-handling
// suite above uses) — none of these tests want a real autosave to fire in
// the background. A short debounce left armed past a test's own `it`
// (e.g. a cell that's still "pending" on purpose when the test ends) is a
// REAL fetch call waiting to happen on whatever `fetch` is globally
// stubbed as by the time it fires — which can be a LATER test's mock,
// silently stealing one of its queued responses (found the hard way:
// this is what broke the unrelated 409-handling tests below the first
// time this suite was written). A test that does need a save to actually
// go out calls `flushNow()` and awaits it directly instead of waiting out
// a timer.
function renderTrackingSaveQueue(initial: { grid: EvaluationScoresResponse | ExamScoresResponse; params: EntryParams }) {
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(
    ({ grid, params }: { grid: EvaluationScoresResponse | ExamScoresResponse; params: EntryParams }) =>
      useScoreEntrySaveQueue(params, grid, { debounceMs: 100_000, maxWaitMs: 100_000, errorRetryMs: 100_000 }),
    { wrapper, initialProps: initial },
  );
}

const EXAM_PARAMS = { classArmId: "arm-1", subjectId: "subj-1", examId: "exam-1", termId: "term-1" };

function examGrid(rows: { studentId: string; status: ExamScoresResponse["rows"][number]["status"] }[]): ExamScoresResponse {
  return {
    classArmId: EXAM_PARAMS.classArmId,
    subjectId: EXAM_PARAMS.subjectId,
    examId: EXAM_PARAMS.examId,
    termId: EXAM_PARAMS.termId,
    termClosed: false,
    locked: false,
    unlockReason: null,
    rows: rows.map((r, i) => ({
      studentId: r.studentId,
      firstName: `S${i}`,
      lastName: "Student",
      admissionNumber: `A${i}`,
      rawScore: null,
      isAbsent: false,
      status: r.status,
    })),
  };
}

describe("useScoreEntrySaveQueue — SYNC_LOCKS", () => {
  it("DRAFT -> PUBLISHED on an open grid: idle cells lock immediately, no reload (acceptance 2)", () => {
    const { result, rerender } = renderTrackingSaveQueue({ grid: GRID, params: PARAMS });
    expect(result.current.cells.get("s1")?.status).toBe("idle");

    act(() => rerender({ grid: { ...GRID, evaluationStatus: "PUBLISHED" }, params: PARAMS }));

    expect(result.current.cells.get("s1")?.status).toBe("locked");
    expect(result.current.cells.get("s2")?.status).toBe("locked");
  });

  it("PUBLISHED -> DRAFT on an open grid: locked cells unlock immediately, values preserved (acceptance 1)", () => {
    const published = { ...GRID, evaluationStatus: "PUBLISHED" as const, rows: [{ ...GRID.rows[0], rawScore: 72 }, GRID.rows[1]] };
    const { result, rerender } = renderTrackingSaveQueue({ grid: published, params: PARAMS });
    expect(result.current.cells.get("s1")?.status).toBe("locked");
    expect(result.current.cells.get("s1")?.value).toBe(72);

    act(() => rerender({ grid: { ...published, evaluationStatus: "DRAFT" }, params: PARAMS }));

    expect(result.current.cells.get("s1")?.status).toBe("idle");
    expect(result.current.cells.get("s1")?.value).toBe(72); // value untouched by the sync
  });

  it("a pending (typed, unsaved) edit survives a DRAFT -> PUBLISHED sync (acceptance 3)", async () => {
    // A cell left "pending" when the test ends has a REAL fetch call
    // waiting to go out (the unmount-triggered flush effect) — drain it
    // deliberately before the test finishes, same reasoning as
    // renderTrackingSaveQueue's own comment, just for a cell this test
    // means to leave pending mid-assertion rather than for the whole
    // test's lifetime.
    mockFetchSequence([
      {
        status: 200,
        body: { classArmId: PARAMS.classArmId, subjectId: PARAMS.subjectId, evaluationId: PARAMS.evaluationId, termId: PARAMS.termId, savedCount: 1, rows: [{ studentId: "s1", rawScore: 60, isAbsent: false, totalScore: 60, autoGrade: null, finalGrade: null, status: "PUBLISHED" }] },
      },
    ]);
    const { result, rerender } = renderTrackingSaveQueue({ grid: GRID, params: PARAMS });
    act(() => result.current.onCellEdit("s1", 60));
    expect(result.current.cells.get("s1")?.status).toBe("pending");

    act(() => rerender({ grid: { ...GRID, evaluationStatus: "PUBLISHED" }, params: PARAMS }));

    // s1 was mid-edit when publish happened — left alone, same as the
    // reducer's own comment: its own save attempt will hit the server's
    // existing lockedStudentIds 409 and lock reactively.
    expect(result.current.cells.get("s1")?.status).toBe("pending");
    expect(result.current.cells.get("s1")?.value).toBe(60);
    // s2 had nothing in flight — locks immediately like any other idle cell.
    expect(result.current.cells.get("s2")?.status).toBe("locked");

    act(() => void result.current.flushNow());
    await waitFor(() => expect(result.current.cells.get("s1")?.status).toBe("saved"));
  });

  it("exam track: a reactively-locked student stays locked when an UNRELATED student's row changes status", async () => {
    mockFetchSequence([
      {
        status: 409,
        body: {
          statusCode: 409,
          message: "already published",
          error: "Conflict",
          path: "",
          timestamp: "t",
          lockedStudentIds: ["s1"],
        },
      },
    ]);
    const draft = examGrid([{ studentId: "s1", status: "DRAFT" }, { studentId: "s2", status: "DRAFT" }]);
    const { result, rerender } = renderTrackingSaveQueue({ grid: draft, params: EXAM_PARAMS });

    act(() => result.current.onCellEdit("s1", 85));
    act(() => void result.current.flushNow());
    await waitFor(() => expect(result.current.cells.get("s1")?.status).toBe("locked"));

    // s1's OWN row still reads DRAFT in this fresh grid (the cache hasn't
    // caught up yet) — only s2's status actually changed.
    act(() =>
      rerender({
        grid: examGrid([{ studentId: "s1", status: "DRAFT" }, { studentId: "s2", status: "PUBLISHED" }]),
        params: EXAM_PARAMS,
      }),
    );

    expect(result.current.cells.get("s1")?.status).toBe("locked"); // untouched
    expect(result.current.cells.get("s2")?.status).toBe("locked"); // genuinely transitioned
  });

  it("exam track: a reactive lock clears once its OWN row actually flips to unlocked", async () => {
    mockFetchSequence([
      {
        status: 409,
        body: { statusCode: 409, message: "already published", error: "Conflict", path: "", timestamp: "t", lockedStudentIds: ["s1"] },
      },
    ]);
    const draft = examGrid([{ studentId: "s1", status: "DRAFT" }, { studentId: "s2", status: "DRAFT" }]);
    const { result, rerender } = renderTrackingSaveQueue({ grid: draft, params: EXAM_PARAMS });

    act(() => result.current.onCellEdit("s1", 85));
    act(() => void result.current.flushNow());
    await waitFor(() => expect(result.current.cells.get("s1")?.status).toBe("locked"));

    // The grid catches up: s1 really was published server-side (reported
    // PUBLISHED), then an unpublish brings it back to DRAFT.
    act(() => rerender({ grid: examGrid([{ studentId: "s1", status: "PUBLISHED" }, { studentId: "s2", status: "DRAFT" }]), params: EXAM_PARAMS }));
    expect(result.current.cells.get("s1")?.status).toBe("locked");

    act(() => rerender({ grid: examGrid([{ studentId: "s1", status: "DRAFT" }, { studentId: "s2", status: "DRAFT" }]), params: EXAM_PARAMS }));
    expect(result.current.cells.get("s1")?.status).toBe("idle");
  });

  it("switching class arm/subject/evaluation resets tracking — nothing leaks from the old roster", () => {
    const { result, rerender } = renderTrackingSaveQueue({ grid: { ...GRID, evaluationStatus: "PUBLISHED" }, params: PARAMS });
    expect(result.current.cells.get("s1")?.status).toBe("locked");

    const otherParams = { classArmId: "arm-2", subjectId: "subj-2", evaluationId: "eval-2", termId: "term-1" };
    const otherGrid: EvaluationScoresResponse = {
      classArmId: otherParams.classArmId,
      subjectId: otherParams.subjectId,
      evaluationId: otherParams.evaluationId,
      termId: otherParams.termId,
      evaluationStatus: "DRAFT",
      termClosed: false,
      locked: false,
      unlockReason: null,
      rows: [{ studentId: "s1", firstName: "A", lastName: "One", admissionNumber: "A1", rawScore: null, isAbsent: false }],
    };

    act(() => rerender({ grid: otherGrid, params: otherParams }));

    // Fresh HYDRATE for the new key: s1 here is a DIFFERENT subject's DRAFT
    // row, not a leftover from the old (PUBLISHED) one — must read idle,
    // and no other studentId should have survived the switch.
    expect(result.current.cells.size).toBe(1);
    expect(result.current.cells.get("s1")?.status).toBe("idle");

    // Prove prevLocked was actually RESET (to false for this new s1), not
    // left stale at the old roster's `true` — a stale `true` would make
    // this next, genuinely-new DRAFT->PUBLISHED transition look like a
    // no-op and get silently skipped.
    act(() => rerender({ grid: { ...otherGrid, evaluationStatus: "PUBLISHED" }, params: otherParams }));
    expect(result.current.cells.get("s1")?.status).toBe("locked");
  });
});

// v0.9 Step 2b (docs/DECISIONS.md) — advisory-lock contention now comes
// back as a 409/503 with `retryable: true`, checked BEFORE the
// pre-existing termLocked/lockedStudentIds 409 branches below. These
// three tests confirm that ordering doesn't break either pre-existing
// body shape, and that the new one is handled distinctly (auto-retried,
// not shown as a hard lock).
describe("useScoreEntrySaveQueue — 409 body handling", () => {
  it("termLocked: still locks the cell with the term-closed message (pre-existing behavior)", async () => {
    mockFetchSequence([
      {
        status: 409,
        body: { statusCode: 409, message: "closed", error: "Conflict", path: "", timestamp: "t", termLocked: true },
      },
    ]);
    const { result } = renderSaveQueue();

    act(() => result.current.onCellEdit("s1", 85));

    await waitFor(() => expect(result.current.cells.get("s1")?.status).toBe("locked"));
    expect(result.current.cells.get("s1")?.error).toBe(
      "This term was just closed. Ask your principal/proprietor to unlock this class and subject before editing.",
    );
  });

  it("lockedStudentIds: still locks only the named students (pre-existing behavior)", async () => {
    mockFetchSequence([
      {
        status: 409,
        body: {
          statusCode: 409,
          message: "published",
          error: "Conflict",
          path: "",
          timestamp: "t",
          lockedStudentIds: ["s1"],
        },
      },
      // The retry of the remaining (non-locked) student(s) succeeds.
      {
        status: 200,
        body: { classArmId: PARAMS.classArmId, subjectId: PARAMS.subjectId, evaluationId: PARAMS.evaluationId, termId: PARAMS.termId, savedCount: 1, rows: [{ studentId: "s2", rawScore: 70, isAbsent: false, totalScore: 70, autoGrade: "B2", finalGrade: "B2", status: "DRAFT" }] },
      },
    ]);
    const { result } = renderSaveQueue();

    act(() => {
      result.current.onCellEdit("s1", 85);
      result.current.onCellEdit("s2", 70);
    });

    await waitFor(() => expect(result.current.cells.get("s1")?.status).toBe("locked"));
    await waitFor(() => expect(result.current.cells.get("s2")?.status).toBe("saved"));
  });

  it("retryable: does NOT lock the cell — shows the server's message and auto-retries", async () => {
    mockFetchSequence([
      {
        status: 409,
        body: {
          statusCode: 409,
          message: "Another save for this record is already in progress. Please try again in a moment.",
          error: "Conflict",
          path: "",
          timestamp: "t",
          retryable: true,
        },
      },
      {
        status: 200,
        body: { classArmId: PARAMS.classArmId, subjectId: PARAMS.subjectId, evaluationId: PARAMS.evaluationId, termId: PARAMS.termId, savedCount: 1, rows: [{ studentId: "s1", rawScore: 85, isAbsent: false, totalScore: 85, autoGrade: "A1", finalGrade: "A1", status: "DRAFT" }] },
      },
    ]);
    const { result } = renderSaveQueue();

    act(() => result.current.onCellEdit("s1", 85));

    await waitFor(() =>
      expect(result.current.cells.get("s1")?.error).toBe(
        "Another save for this record is already in progress. Please try again in a moment.",
      ),
    );
    expect(result.current.cells.get("s1")?.status).not.toBe("locked");

    // The scheduled retry (errorRetryMs: 20) fires on its own and succeeds
    // against the second mocked response, with no further user action.
    await waitFor(() => expect(result.current.cells.get("s1")?.status).toBe("saved"), { timeout: 2000 });
  });
});

// v0.9.1 (docs/DECISIONS.md) — a cell left "pending" at the moment this
// hook's component unmounts (a teacher typing a score, then clicking away
// before the debounce fires) used to loop forever: stateRef freezes at
// whatever it was at the last real render once unmounted (the effect that
// keeps it in sync can never run again), so attemptFlush's own "stranded
// during flight" re-check saw the SAME frozen "pending" cell on every
// pass and called itself again — a tight loop making a real network call
// each time, for as long as the tab's JS kept running. Found as an OOM
// while writing an unrelated SYNC_LOCKS test; unrelated to that feature.
function mockCountingFetch(status: number, body: unknown, delayMs = 50) {
  let count = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      count++;
      // A real fetch always yields to a real I/O tick — matches every
      // other mock in this file; without it a microtask-only loop can
      // look artificially bounded in a way production traffic wouldn't.
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
    }),
  );
  return () => count;
}

const SAVED_S1 = {
  classArmId: PARAMS.classArmId,
  subjectId: PARAMS.subjectId,
  evaluationId: PARAMS.evaluationId,
  termId: PARAMS.termId,
  savedCount: 1,
  rows: [{ studentId: "s1", rawScore: 85, isAbsent: false, totalScore: 85, autoGrade: "A1", finalGrade: "A1", status: "DRAFT" }],
};

const RETRYABLE_409 = {
  statusCode: 409,
  message: "Another save for this record is already in progress. Please try again in a moment.",
  error: "Conflict",
  path: "",
  timestamp: "t",
  retryable: true,
};

describe("useScoreEntrySaveQueue — stop the re-flush loop after unmount", () => {
  it("unmount inside the debounce window sends the pending edit exactly once, not a re-flush loop", async () => {
    const getCount = mockCountingFetch(200, SAVED_S1);
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    // No timing override -- the real production debounce (600ms default)
    // is what a teacher actually experiences when clicking away mid-type.
    const { result, unmount } = renderHook(() => useScoreEntrySaveQueue(PARAMS, GRID), { wrapper });

    act(() => result.current.onCellEdit("s1", 85));
    expect(result.current.cells.get("s1")?.status).toBe("pending");

    unmount(); // the user navigates away well inside the 600ms window

    await new Promise((resolve) => setTimeout(resolve, 2000));

    expect(getCount()).toBe(1);
  });

  it("if that one unmount-time save 409s retryably, no further PUTs fire from the unmounted hook", async () => {
    const getCount = mockCountingFetch(409, RETRYABLE_409);
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useScoreEntrySaveQueue(PARAMS, GRID), { wrapper });

    act(() => result.current.onCellEdit("s1", 85));
    unmount();

    await new Promise((resolve) => setTimeout(resolve, 2000));

    expect(getCount()).toBe(1);
  });

  it("StrictMode: a save still fires exactly once end to end, and the retry path still works afterward (the disposed flag isn't stuck true)", async () => {
    const responses = [{ status: 409, body: RETRYABLE_409 }, { status: 200, body: SAVED_S1 }];
    let count = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const response = responses[Math.min(count, responses.length - 1)];
        count++;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { ok: response.status >= 200 && response.status < 300, status: response.status, json: async () => response.body } as Response;
      }),
    );
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </StrictMode>
    );
    // StrictMode double-invokes this hook's effects on mount (mount ->
    // cleanup -> mount again) in development, specifically to catch a
    // disposed-style flag that isn't reset on the real mount.
    const { result } = renderHook(
      () => useScoreEntrySaveQueue(PARAMS, GRID, { debounceMs: 20, maxWaitMs: 200, errorRetryMs: 50 }),
      { wrapper },
    );

    act(() => result.current.onCellEdit("s1", 85));

    // First attempt 409s retryably...
    await waitFor(() => expect(result.current.cells.get("s1")?.error).toBe(RETRYABLE_409.message), { timeout: 1500 });
    // ...and the scheduled retry still fires and succeeds on its own --
    // if disposedRef were stuck true from StrictMode's simulated
    // cleanup, this would time out instead.
    await waitFor(() => expect(result.current.cells.get("s1")?.status).toBe("saved"), { timeout: 1500 });
    expect(count).toBe(2); // exactly one failed attempt, one successful retry -- no duplicates
  });
});
