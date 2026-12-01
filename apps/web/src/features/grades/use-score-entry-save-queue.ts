import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { EvaluationScoresResponse, ExamScoresResponse, ResultStatus, SaveEvaluationScoresResponse, SaveExamScoresResponse } from "@scholametric/shared";
import { apiRequest, ApiError, getErrorMessage } from "../../lib/api-client";
import { type EntryParams, entryId, idFieldName, scoresEndpoint, scoresQueryKey } from "./score-entry-track";

// v0.9.1 (docs/DECISIONS.md) — shared by HYDRATE and the SYNC_LOCKS effect
// below so the two can never compute even slightly different "is this row
// published" answers. Deliberately PUBLISHED-only, same gap HYDRATE's
// exam branch already had (PENDING_APPROVAL also blocks a save
// server-side — see exams.service.ts's own lock check — but isn't
// proactively reflected here; the reactive lockedStudentIds 409 path
// still catches it, same as before this change). Logged, not fixed here.
function isRowLocked(status: ResultStatus): boolean {
  return status === "PUBLISHED";
}

export type CellStatus = "idle" | "pending" | "saving" | "saved" | "error" | "locked";

export interface CellState {
  value: number | null;
  // SPEC_V0.5.md §2.1 — orthogonal to the save-lifecycle status above, not
  // a seventh status: mirrors the backend's own rawScore/isAbsent mutual
  // exclusion (a cell can be "pending" AND isAbsent). null value + false =
  // blank/not-entered; null value + true = "Abs".
  isAbsent: boolean;
  serverValue: number | null;
  serverIsAbsent: boolean;
  status: CellStatus;
  error?: string;
}

interface SentValue {
  value: number | null;
  isAbsent: boolean;
}

type Action =
  | { type: "HYDRATE"; rows: { studentId: string; rawScore: number | null; isAbsent: boolean; locked: boolean }[] }
  | { type: "EDIT"; studentId: string; value: number | null; isAbsent: boolean }
  | { type: "FLUSH_START"; studentIds: string[] }
  | { type: "FLUSH_SUCCESS"; sent: Map<string, SentValue>; results: Map<string, SentValue> }
  | { type: "FLUSH_ERROR"; sent: Map<string, SentValue>; message: string }
  | { type: "REQUEUE"; studentIds: string[] }
  | { type: "LOCK"; studentIds: string[]; message?: string }
  | { type: "SYNC_LOCKS"; rows: { studentId: string; locked: boolean }[] };

type State = Map<string, CellState>;

const PUBLISHED_LOCK_MESSAGE = "Published — ask an admin to unpublish before editing.";

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "HYDRATE": {
      const next: State = new Map();
      for (const row of action.rows) {
        next.set(row.studentId, {
          value: row.rawScore,
          isAbsent: row.isAbsent,
          serverValue: row.rawScore,
          serverIsAbsent: row.isAbsent,
          status: row.locked ? "locked" : "idle",
        });
      }
      return next;
    }
    case "EDIT": {
      const current = state.get(action.studentId);
      if (!current || current.status === "locked") return state;
      const next = new Map(state);
      const isDirty = action.value !== current.serverValue || action.isAbsent !== current.serverIsAbsent;
      next.set(action.studentId, {
        ...current,
        value: action.value,
        isAbsent: action.isAbsent,
        status: isDirty ? "pending" : "idle",
        error: undefined,
      });
      return next;
    }
    case "FLUSH_START": {
      const next = new Map(state);
      for (const id of action.studentIds) {
        const current = next.get(id);
        if (current) next.set(id, { ...current, status: "saving" });
      }
      return next;
    }
    case "FLUSH_SUCCESS": {
      const next = new Map(state);
      for (const [id, sentValue] of action.sent) {
        const current = next.get(id);
        // clobber guard: re-edited mid-flight, ignore this stale response
        if (!current || current.value !== sentValue.value || current.isAbsent !== sentValue.isAbsent) continue;
        const confirmed = action.results.get(id) ?? sentValue;
        next.set(id, { ...current, status: "saved", serverValue: confirmed.value, serverIsAbsent: confirmed.isAbsent });
      }
      return next;
    }
    case "FLUSH_ERROR": {
      const next = new Map(state);
      for (const [id, sentValue] of action.sent) {
        const current = next.get(id);
        if (!current || current.value !== sentValue.value || current.isAbsent !== sentValue.isAbsent) continue; // already re-edited; next flush sends the new value
        next.set(id, { ...current, status: "error", error: action.message });
      }
      return next;
    }
    case "REQUEUE": {
      const next = new Map(state);
      for (const id of action.studentIds) {
        const current = next.get(id);
        if (current && current.status === "saving") next.set(id, { ...current, status: "pending" });
      }
      return next;
    }
    case "LOCK": {
      const next = new Map(state);
      for (const id of action.studentIds) {
        const current = next.get(id);
        if (current) {
          next.set(id, {
            ...current,
            status: "locked",
            error: action.message ?? PUBLISHED_LOCK_MESSAGE,
          });
        }
      }
      return next;
    }
    // v0.9.1 (docs/DECISIONS.md) — reacts to a PUBLISHED<->DRAFT transition
    // on an already-open grid (publish/unpublish from another tab, or the
    // same page after a mutation elsewhere on it), so cells track the
    // server without a reload. Keyed on a per-studentId PREVIOUS-vs-CURRENT
    // comparison done by the effect below, not on the cell's own current
    // status — `rows` here only ever contains studentIds whose computed
    // locked value actually changed, so "untouched" rows never reach this
    // case at all. A cell mid-save (pending/saving) or already erroring is
    // left alone on a false->true transition — its own save attempt will
    // hit the server's existing lockedStudentIds 409 and lock reactively,
    // same as before this change; "saved" is NOT skipped (a transient
    // post-save flash, its value is already persisted, locking it early is
    // harmless). true->false unlocks any currently-locked cell regardless
    // of how it got locked (including one a 409 locked reactively) — once
    // the signature itself confirms unlocked, that's authoritative.
    case "SYNC_LOCKS": {
      const next = new Map(state);
      let changed = false;
      for (const row of action.rows) {
        const current = next.get(row.studentId);
        if (!current) continue;
        if (row.locked) {
          if (current.status === "pending" || current.status === "saving" || current.status === "error") continue;
          next.set(row.studentId, { ...current, status: "locked", error: undefined });
        } else {
          if (current.status !== "locked") continue;
          next.set(row.studentId, { ...current, status: "idle", error: undefined });
        }
        changed = true;
      }
      return changed ? next : state;
    }
    default:
      return state;
  }
}

const DEFAULT_DEBOUNCE_MS = 600;
const DEFAULT_MAX_WAIT_MS = 2000;
const DEFAULT_ERROR_RETRY_MS = 3000;
const MAX_BATCH_SIZE = 25;

export interface ScoreEntrySaveQueueTiming {
  debounceMs?: number;
  maxWaitMs?: number;
  errorRetryMs?: number;
}

// Timing is overridable (test-only in practice) so Vitest can exercise
// real debounce/max-wait/retry behavior in milliseconds instead of
// waiting out the production delays — the state machine under test is
// identical either way, only the clock changes.
//
// v0.7 step 3 (SPEC_V0.7.md §3): shared between both tracks — `params`
// is the EntryParams union (score-entry-track.ts), discriminated by
// shape (evaluationId vs examId present), not a separate `track` arg.
// Every branch below that used to hardcode the evaluation endpoint/id
// field now goes through entryId()/idFieldName()/scoresEndpoint()/
// scoresQueryKey() instead — for an evaluation caller these resolve to
// EXACTLY the same strings as before the generalization (same URL, same
// body shape, same cache key), which is what keeps this reuse invisible
// to the v0.7 step 2 evaluation grid and its tests.
export function useScoreEntrySaveQueue(
  params: EntryParams,
  grid: EvaluationScoresResponse | ExamScoresResponse | undefined,
  timing: ScoreEntrySaveQueueTiming = {},
) {
  const DEBOUNCE_MS = timing.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const MAX_WAIT_MS = timing.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const ERROR_RETRY_MS = timing.errorRetryMs ?? DEFAULT_ERROR_RETRY_MS;
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(reducer, new Map<string, CellState>());
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const hydratedKeyRef = useRef<string | null>(null);
  // v0.9.1 (docs/DECISIONS.md) — the PUBLISHED-lock signature at the time
  // each studentId was last reconciled (by HYDRATE below, or by the
  // SYNC_LOCKS effect that follows it), keyed by studentId so a per-row
  // exam-track transition can be told apart from an unrelated row's. Reset
  // (not merged) by HYDRATE on every params-key change — SYNC_LOCKS must
  // never compare against a map left over from the PREVIOUS class/subject/
  // evaluation, which is also why that effect is declared AFTER this one:
  // within one commit, effects run in declaration order, so HYDRATE's own
  // reset (below) always lands before SYNC_LOCKS reads this ref for the
  // new key. See use-score-entry-save-queue.test.tsx's switch-params test.
  const prevLockedRef = useRef<Map<string, boolean>>(new Map());

  useEffect(() => {
    if (!grid) return;
    const key = scoresQueryKey(params).join("|");
    if (hydratedKeyRef.current === key) return; // don't clobber in-progress edits on an unrelated cache update
    hydratedKeyRef.current = key;
    // v0.7.4 step 1 (SPEC_V0.7.4.md §2) — evaluations moved their
    // PUBLISHED-lock to a single top-level `evaluationStatus` field
    // (publish is now atomic across an evaluation's whole roster, so
    // there's no per-row variance left to represent); exams are
    // untouched this step and still carry a per-row `status` (subject-
    // level, can genuinely vary row to row). Narrowed on `grid` itself
    // (not a hoisted boolean) so each branch's row type stays correct.
    const rows = "evaluationId" in grid
      ? grid.rows.map((row) => ({
          studentId: row.studentId,
          rawScore: row.rawScore,
          isAbsent: row.isAbsent,
          locked: isRowLocked(grid.evaluationStatus),
        }))
      : grid.rows.map((row) => ({
          studentId: row.studentId,
          rawScore: row.rawScore,
          isAbsent: row.isAbsent,
          locked: isRowLocked(row.status),
        }));
    // Deliberately NOT folding grid.locked (term-wide) in here — HYDRATE
    // only runs ONCE per params key (see the guard above, by design, to
    // protect in-progress edits from a later cache update), so anything
    // baked in at hydrate time would go stale the moment an unlock/relock
    // changes grid.locked without a full remount. Term-wide lock is
    // instead read LIVE from gridQuery.data on every render (see
    // ScoreEntryGrid) — PUBLISHED-lock now tracks the server reactively
    // too (see the SYNC_LOCKS effect below), but starts here, at hydrate.
    dispatch({ type: "HYDRATE", rows });
    prevLockedRef.current = new Map(rows.map((row) => [row.studentId, row.locked]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grid, params.classArmId, params.subjectId, entryId(params), params.termId]);

  // v0.9.1 (docs/DECISIONS.md) — found in the v0.9 walk: a grid left open
  // across an Unpublish stayed locked until a reload, and across a
  // Publish stayed editable until a save 409'd. HYDRATE only ever runs
  // once per params key (by design, see above), so it can't be the thing
  // that reacts here. This effect is declared AFTER the HYDRATE effect —
  // load-bearing, see prevLockedRef's own comment above — and is keyed on
  // a per-row computed lock signature (string), not on `grid` itself, so
  // it does NOT fire on every grid refetch/update, only when some row's
  // actual PUBLISHED-vs-not answer changes. Dispatches ONLY the rows whose
  // computed value differs from prevLockedRef, so an unrelated row
  // changing (e.g. a different exam-track student being approved) can
  // never be mistaken for THIS row changing — protects a cell a 409 just
  // locked reactively from being cleared by a refetch that doesn't
  // actually concern it (see use-score-entry-save-queue.test.tsx).
  const lockSignature = !grid
    ? null
    : "evaluationId" in grid
      ? `eval:${grid.evaluationStatus}`
      : `exam:${grid.rows.map((row) => `${row.studentId}:${row.status}`).join(",")}`;

  useEffect(() => {
    if (!grid) return;
    const computed = "evaluationId" in grid
      ? grid.rows.map((row) => ({ studentId: row.studentId, locked: isRowLocked(grid.evaluationStatus) }))
      : grid.rows.map((row) => ({ studentId: row.studentId, locked: isRowLocked(row.status) }));
    const changedRows = computed.filter((row) => prevLockedRef.current.get(row.studentId) !== row.locked);
    if (changedRows.length === 0) return;
    dispatch({ type: "SYNC_LOCKS", rows: changedRows });
    for (const row of changedRows) {
      prevLockedRef.current.set(row.studentId, row.locked);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockSignature]);

  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxWaitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushInFlightRef = useRef(false);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const clearTimers = useCallback(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    if (maxWaitTimer.current) clearTimeout(maxWaitTimer.current);
    debounceTimer.current = null;
    maxWaitTimer.current = null;
  }, []);

  const sendBatch = useCallback(
    async (studentIds: string[]): Promise<void> => {
      if (studentIds.length === 0) return;
      const sent = new Map<string, SentValue>(
        studentIds.map((id) => {
          const cell = stateRef.current.get(id);
          return [id, { value: cell?.value ?? null, isAbsent: cell?.isAbsent ?? false }];
        }),
      );
      dispatch({ type: "FLUSH_START", studentIds });

      try {
        const response = await apiRequest<SaveEvaluationScoresResponse | SaveExamScoresResponse>(scoresEndpoint(paramsRef.current), {
          method: "PUT",
          body: {
            classArmId: paramsRef.current.classArmId,
            subjectId: paramsRef.current.subjectId,
            termId: paramsRef.current.termId,
            [idFieldName(paramsRef.current)]: entryId(paramsRef.current),
            scores: studentIds.map((id) => {
              const value = sent.get(id)!;
              return { studentId: id, rawScore: value.value, isAbsent: value.isAbsent };
            }),
          },
        });
        const results = new Map<string, SentValue>(
          response.rows.map((row) => [row.studentId, { value: row.rawScore, isAbsent: row.isAbsent }]),
        );
        dispatch({ type: "FLUSH_SUCCESS", sent, results });
        // v0.7.4 step 1 (SPEC_V0.7.4.md §2) — branched on the discriminant
        // (`evaluationId` vs `examId`) rather than a single generic
        // `old.rows.map`, same reasoning as the HYDRATE effect above: the
        // two row types diverged once evaluations dropped their per-row
        // `status`, so a union-wide map can no longer produce a value
        // that's still assignable back to EvaluationScoresResponse |
        // ExamScoresResponse.
        queryClient.setQueryData<EvaluationScoresResponse | ExamScoresResponse>(scoresQueryKey(paramsRef.current), (old) => {
          if (!old) return old;
          if ("evaluationId" in old) {
            return {
              ...old,
              rows: old.rows.map((row) => {
                const result = results.get(row.studentId);
                return result ? { ...row, rawScore: result.value, isAbsent: result.isAbsent } : row;
              }),
            };
          }
          return {
            ...old,
            rows: old.rows.map((row) => {
              const result = results.get(row.studentId);
              return result ? { ...row, rawScore: result.value, isAbsent: result.isAbsent } : row;
            }),
          };
        });
      } catch (error) {
        // v0.9 Step 2b (docs/DECISIONS.md) — advisory-lock contention
        // (another save on the same class/subject/term in flight, or the
        // server briefly out of pool capacity) now comes back as a 409 or
        // 503 with `retryable: true`, instead of hanging. Checked BEFORE
        // termLocked/lockedStudentIds below so a future addition to either
        // of those bodies can never be mistaken for this transient,
        // automatically-retried case. Reuses the same FLUSH_ERROR +
        // scheduleRetry mechanism the generic catch below already has —
        // called out explicitly (rather than just falling through to it)
        // so this path has its own name to test against.
        if (error instanceof ApiError && (error.status === 409 || error.status === 503) && error.body?.retryable) {
          dispatch({ type: "FLUSH_ERROR", sent, message: getErrorMessage(error, "Couldn't save. Retrying…") });
          scheduleRetry(ERROR_RETRY_MS);
          return;
        }

        if (error instanceof ApiError && error.status === 409 && error.body?.termLocked) {
          // Whole-slice lock (SPEC_V0.5.md §2.3) — every requested student
          // in this batch is affected, not just specific ones (unlike the
          // published-lock case below, term_unlocks isn't per-student). In
          // practice this is a race: the scores GET (either track) already
          // renders locked-from-load, so reaching this means the term closed or
          // was relocked while this save was already in flight.
          dispatch({
            type: "LOCK",
            studentIds,
            message: "This term was just closed. Ask your principal/proprietor to unlock this class and subject before editing.",
          });
          return;
        }

        if (error instanceof ApiError && error.status === 409 && error.body?.lockedStudentIds) {
          const locked = error.body.lockedStudentIds.filter((id) => studentIds.includes(id));
          const remaining = studentIds.filter((id) => !locked.includes(id));
          dispatch({ type: "LOCK", studentIds: locked });
          dispatch({ type: "REQUEUE", studentIds: remaining });
          // The locked ones are known-bad; the rest weren't the problem —
          // retry them as one fresh batch right away rather than waiting
          // for the next debounce cycle.
          if (remaining.length > 0) await sendBatch(remaining);
          return;
        }

        if (error instanceof ApiError && error.status === 400 && studentIds.length > 1) {
          // The batch is atomic and we don't know which single cell is
          // bad — split and retry individually so the valid ones still
          // save and only the genuinely bad one keeps failing.
          dispatch({ type: "REQUEUE", studentIds });
          await Promise.allSettled(studentIds.map((id) => sendBatch([id])));
          return;
        }

        dispatch({ type: "FLUSH_ERROR", sent, message: getErrorMessage(error, "Couldn't save. Retrying…") });
        scheduleRetry(ERROR_RETRY_MS);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient],
  );

  // v0.9.1 (docs/DECISIONS.md) — true once this hook's owning component
  // has unmounted. `stateRef.current` freezes at whatever it was at the
  // last real render once that happens (the effect that keeps it in sync
  // can never run again, since there's no more rendering) — so without
  // this flag, attemptFlush's own "stranded during flight" re-check below
  // would see the SAME frozen cell forever and keep calling itself, a
  // genuine infinite loop making a real network call every pass, not a
  // hang (found as an OOM, unrelated to the SYNC_LOCKS test it surfaced
  // in). Reset to false in the SAME effect that flips it true on
  // cleanup, not just a useRef(false) at declaration — StrictMode
  // double-invokes this effect on mount in development (mount -> cleanup
  // -> mount again) specifically to catch a flag that isn't reset on the
  // real mount; without the reset here, that simulated cleanup would
  // leave this stuck true for the component's entire real lifetime.
  const disposedRef = useRef(false);
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
    };
  }, []);

  const attemptFlush = useCallback(async () => {
    if (flushInFlightRef.current) return;
    const pending = [...stateRef.current.entries()]
      .filter(([, cell]) => cell.status === "pending" || cell.status === "error")
      .map(([id]) => id);
    if (pending.length === 0) return;

    flushInFlightRef.current = true;
    clearTimers();
    try {
      // Bounded batch size as a defensive cap, not the normal path — under
      // regular typing pace the debounce/max-wait triggers keep batches
      // small on their own.
      for (let i = 0; i < pending.length; i += MAX_BATCH_SIZE) {
        await sendBatch(pending.slice(i, i + MAX_BATCH_SIZE));
      }
    } finally {
      flushInFlightRef.current = false;
      // An edit made WHILE this flush was in flight has its own debounce/
      // max-wait timers — on a slow save (>MAX_WAIT_MS, e.g. a bad 2G
      // connection) both can fire before this flush resolves, find
      // flushInFlightRef still true, and early-return with nothing armed
      // (one-shot timers, not rearmed). Left alone, that cell would sit
      // "pending" until the next keystroke or unmount. Re-check for
      // leftover pending work now and flush again immediately — "error"
      // cells are excluded since sendBatch's catch already arms its own
      // scheduleRetry backoff independently; re-triggering them here too
      // would bypass that backoff and hammer the server on a persistent
      // failure.
      const strandedDuringFlight = [...stateRef.current.entries()].some(([, cell]) => cell.status === "pending");
      // Only re-enter while still mounted — see disposedRef's own comment
      // above. The unmount-triggered call (the cleanup effect below) is
      // deliberately left UNGUARDED: it's what sends the teacher's last
      // keystroke, so it must still fire that one time even though
      // disposedRef is already true by the moment it runs.
      if (strandedDuringFlight && !disposedRef.current) void attemptFlush();
    }
  }, [clearTimers, sendBatch]);

  const scheduleRetry = useCallback(
    (delayMs: number) => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      debounceTimer.current = setTimeout(() => {
        if (disposedRef.current) return;
        void attemptFlush();
      }, delayMs);
    },
    [attemptFlush],
  );

  const scheduleFlush = useCallback(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      if (disposedRef.current) return;
      void attemptFlush();
    }, DEBOUNCE_MS);
    if (!maxWaitTimer.current) {
      maxWaitTimer.current = setTimeout(() => {
        maxWaitTimer.current = null;
        if (disposedRef.current) return;
        void attemptFlush();
      }, MAX_WAIT_MS);
    }
  }, [attemptFlush, DEBOUNCE_MS, MAX_WAIT_MS]);

  const onCellEdit = useCallback(
    (studentId: string, value: number | null) => {
      dispatch({ type: "EDIT", studentId, value, isAbsent: false });
      scheduleFlush();
    },
    [scheduleFlush],
  );

  // Keyboard-first absent toggle (SPEC_V0.5.md §2.1) — pressing "A" in a
  // focused cell, or clicking the row's Abs chip. Turning absent ON clears
  // any typed value (mutual exclusion, same as the backend's CHECK);
  // turning it OFF returns to a blank, editable cell, not to 0.
  const onToggleAbsent = useCallback(
    (studentId: string) => {
      const current = stateRef.current.get(studentId);
      if (!current || current.status === "locked") return;
      dispatch({ type: "EDIT", studentId, value: null, isAbsent: !current.isAbsent });
      scheduleFlush();
    },
    [scheduleFlush],
  );

  // Flush whatever's pending on unmount / navigating away from the grid.
  // This entry call is intentionally UNGUARDED by disposedRef — it must
  // still fire once no matter which of this hook's two unmount-cleanup
  // effects React happens to run first (their relative order doesn't
  // matter here: this call doesn't check disposedRef, and disposedRef's
  // own effect, above, only ever gates RE-entrant calls made later).
  useEffect(() => {
    return () => {
      void attemptFlush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Best-effort warning against an accidental tab close/navigation with
  // unsaved edits — can't guarantee the save completes on unload (fetch
  // isn't reliable there), this just stops the accident.
  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      const hasPending = [...stateRef.current.values()].some((cell) => cell.status === "pending" || cell.status === "error" || cell.status === "saving");
      if (hasPending) {
        event.preventDefault();
        event.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  const isDirty = useMemo(
    () => [...state.values()].some((cell) => cell.status === "pending" || cell.status === "error" || cell.status === "saving"),
    [state],
  );

  return {
    cells: state,
    onCellEdit,
    onToggleAbsent,
    flushNow: attemptFlush,
    isDirty,
  };
}
