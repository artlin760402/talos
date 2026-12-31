"""Automatic bounded re-runs for scheduled fires that provably ran no tools.

Inspired by Claude Cowork (desktop changelog v1.46388.1, 2026-09-04): "automatic re-runs
(after 5, 15, and 30 minutes) for a scheduled task that could not reach the model at all,
for example right after the computer wakes behind a VPN."

The classes are deliberately narrow:

* model-unreachable: a transient network/DNS failure with zero completed API calls;
* session-storage-busy: the turn failed closed on a locked session store before any
  tool call or tool result in the current turn (#138160).

Either way, re-running cannot double a tool side effect — unlike a generic failure
retry (see PR #16512), which has to answer for one-shot dispatch accounting and mid-run
side effects. One-shots get the same ladder (``plan_oneshot_retry``): their dispatch,
pre-claimed by ``claim_dispatch`` (at-most-times, #38758), is handed back only because the
failed run provably did nothing, and each rung re-claims it before running.

Cowork v5.1231.0 (2026-11-10) widened the same idea to provider-side outages: "retry a run
that fails on a server error from your provider or gateway, such as 500 or 529, before Claude
responds." Hermes matches that: a turn the agent itself ends with a transient provider verdict
(``agent.error_classifier.TRANSIENT_REASONS``: server_error / overloaded / timeout) after its own
retries, still with zero completed model calls, rides the same ladder. Rate limits and quota
walls stay with ``cron/quota_hold.py``; auth, billing and policy refusals never retry.

While a retry is pending the failure notice is suppressed (Cowork re-runs silently); a
run that gets past the transient gate — success or not — resets the ladder. Disable with
``cron.retry_unreachable: false`` in config.yaml.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Dict, Optional

from cron import extra_fire
from cron.constants import is_recurring
from hermes_time import now as _hermes_now

logger = logging.getLogger("cron.scheduler")

# Cowork's ladder: re-run after 5, 15, then 30 minutes; then give up until the
# schedule's own next occurrence.
RETRY_DELAYS_SECONDS: tuple[int, ...] = (300, 900, 1800)

MODEL_UNREACHABLE_CAUSE = "model_unreachable"
STORAGE_BUSY_CAUSE = "storage_busy"

# A locked session store has already outwaited the store's own write patience by
# the time the turn fails closed, so its ladder is shorter: two re-runs, then the
# schedule's own next occurrence.
STORAGE_BUSY_RETRY_DELAYS_SECONDS: tuple[int, ...] = (60, 300)

_RETRY_DELAYS_BY_CAUSE: dict[str, tuple[int, ...]] = {
    MODEL_UNREACHABLE_CAUSE: RETRY_DELAYS_SECONDS,
    STORAGE_BUSY_CAUSE: STORAGE_BUSY_RETRY_DELAYS_SECONDS,
}

# Persisted on the job while a retry cycle is active: {"attempt": <1-based count of
# retries already scheduled>, "at": <ISO instant of the pending retry>, "expr": <the cron
# expression it was planned under>, "cause": <which transient class parked it>}. Cleared
# by any run that gets past the transient gate.
STATE_KEY = "unreachable_retry"


def retry_enabled(cfg: Optional[dict] = None) -> bool:
    """``cron.retry_unreachable`` — default ON (spend-neutral: only fires when zero
    model calls were made)."""
    if cfg is None:
        try:
            from hermes_cli.config import load_config

            cfg = load_config() or {}
        except Exception:  # config unreadable — keep the reliability default
            return True
    cron_cfg = (cfg or {}).get("cron")
    if not isinstance(cron_cfg, dict):
        return True
    return cron_cfg.get("retry_unreachable") is not False


def failed_turn_error(result: dict[str, Any], final_response_text: str = "") -> RuntimeError:
    """The exception the scheduler raises for a failed turn: the same text as before, plus the
    turn's classified ``failure_reason`` for ``is_model_unreachable_failure``."""
    error = RuntimeError(result.get("error") or final_response_text or "agent reported failure")
    error.__dict__["failure_reason"] = result.get("failure_reason")
    return error


def is_model_unreachable_failure(exc: BaseException, agent: Any = None) -> bool:
    """True when *agent* (may be ``None``) never completed a model call — the run consumed
    nothing and executed nothing — and *exc* is a transient network/DNS failure or a failed
    turn whose verdict is a transient provider outage (5xx / overloaded / timeout)."""
    if int(getattr(agent, "session_api_calls", 0) or 0) > 0:
        return False
    from agent.error_classifier import TRANSIENT_REASONS
    from cron.scheduler_preflight import _is_transient_provider_resolve_error

    if getattr(exc, "failure_reason", None) in {r.value for r in TRANSIENT_REASONS}:
        return True
    return _is_transient_provider_resolve_error(exc)


def is_session_storage_busy_failure(result: Any) -> bool:
    """True for a locked-store turn failure no tool of the turn ran before.

    The finalizer stamps ``session_persistence_failed:locked`` when a write hit
    the SQLite lock; on the tool round that is either the tool-call row (saved
    BEFORE its tools run, ``agent/turn_tool_round.py``) or a tool result saved
    after one ran. ``tool_calls_attempted`` (``agent/turn_tool_tally.py``, set
    at the single tool-dispatch seam and exported only when non-zero) is the
    turn-wide proof that nothing was dispatched, whatever a context engine did
    to the transcript."""
    return (isinstance(result, dict) and result.get("failed") is True
            and result.get("failure_reason") == "session_persistence_failed:locked"
            and not result.get("tool_calls_attempted"))


def flag_transient_retry_failure(
    job: dict[str, Any], exc: BaseException, agent: Any = None, result: Any = None,
) -> Optional[str]:
    """Flag a failed run for the bounded ladder; returns its cause or ``None``.

    A run the re-run cannot repeat is never flagged; its failure alerts and the job waits
    for its own next occurrence:

    * a pre-run ``script`` already ran and may have consumed its trigger (a deleted
      readiness file): the re-run sees ``wakeAgent: false`` and records an empty success;
    * a ``monitor_script``/``monitor_url`` source stored the changed output's hash before
      the agent ran (``cron/monitor.py``): the re-run sees no change and stays silent;
    * a manual run-now (``extra_fire``) or a run scoped by a one-fire ``manual_run_prompt``:
      completion consumes that prompt and keeps the pending slot, so a re-run would move
      the slot and run the base prompt instead."""
    if (job.get("script") or job.get("monitor_script") or job.get("monitor_url")
            or job.get("manual_run_prompt") or extra_fire.is_extra(job)):
        return None
    if is_model_unreachable_failure(exc, agent):
        job["_model_unreachable"] = True
        return MODEL_UNREACHABLE_CAUSE
    if is_session_storage_busy_failure(result):
        job["_session_storage_busy"] = True
        return STORAGE_BUSY_CAUSE
    return None


def _normalize_cause(cause: Any) -> str:
    return cause if cause in _RETRY_DELAYS_BY_CAUSE else MODEL_UNREACHABLE_CAUSE


def _retry_cause(job: dict[str, Any]) -> str:
    if job.get("_session_storage_busy"):
        return STORAGE_BUSY_CAUSE
    if job.get("_model_unreachable"):
        return MODEL_UNREACHABLE_CAUSE
    return _normalize_cause((job.get(STATE_KEY) or {}).get("cause"))


def _retry_delays(cause: Any) -> tuple[int, ...]:
    return _RETRY_DELAYS_BY_CAUSE[_normalize_cause(cause)]


def _is_oneshot(job: dict[str, Any]) -> bool:
    return (job.get("schedule") or {}).get("kind") == "once"


def _ladder_applies(job: dict[str, Any]) -> bool:
    """The ladder's applicability gate: a clock schedule, not paused, and enabled in config."""
    return (is_recurring(job) or _is_oneshot(job)) and job.get("state") != "paused" and retry_enabled()


def _ladder_instant(job: dict[str, Any], natural_next: Optional[datetime],
                    now: datetime, cause: Any = None) -> Optional[datetime]:
    """The ladder instant ``plan_retry`` parks for this flagged failure, or None when it
    parks nothing: paused, disabled, ladder exhausted, or the schedule's
    own *natural_next* fires at or before the rung. The single source of that decision
    for ``plan_retry`` and ``will_retry``."""
    delays = _retry_delays(_retry_cause(job) if cause is None else cause)
    attempt = int((job.get(STATE_KEY) or {}).get("attempt") or 0)
    if attempt >= len(delays) or not _ladder_applies(job):
        return None
    # late: jobs imports this module's helpers
    from cron.jobs import _instant_at_or_before, _seconds_after

    retry_dt = _seconds_after(now, delays[attempt])
    if natural_next is not None and _instant_at_or_before(natural_next, retry_dt):
        return None  # the natural occurrence IS the retry
    return retry_dt


def will_retry(job: dict[str, Any]) -> bool:
    """True iff ``plan_retry`` will park a re-run for this flagged failure, so the scheduler
    may hold the interim notice. Called before ``mark_job_run``."""
    if _is_oneshot(job):
        return _ladder_instant(job, None, _hermes_now()) is not None
    repeat = job.get("repeat") or {}
    times = repeat.get("times")
    counted = 0 if is_retry_run(job) else 1  # a ladder re-run does not count (``ladder_rung``)
    if times is not None and times > 0 and int(repeat.get("completed") or 0) + counted >= times:
        return False  # _advance_after_run completes the job; plan_retry never runs
    from cron.jobs import _parse_aware, compute_next_run

    now = _hermes_now()
    natural_next = _parse_aware(compute_next_run(
        job.get("schedule") or {}, now.isoformat(), timezone=job.get("timezone")))
    if natural_next is None:
        # The natural occurrence is uncomputable (e.g. croniter missing): _advance_after_run
        # leaves the record state=error — terminal — so plan_retry never runs either.
        return False
    return _ladder_instant(job, natural_next, now) is not None


def plan_oneshot_retry(job: dict[str, Any], *, cause: Any = MODEL_UNREACHABLE_CAUSE) -> bool:
    """Called under the jobs lock INSTEAD of ``_advance_after_run`` for a failed, flagged run.

    A one-shot has no natural next occurrence, so without this a reminder due while the host
    was offline is spent on a run that never reached the model. Parks the next rung, hands back
    the dispatch ``claim_dispatch`` took (the run did nothing), and returns True; False when the
    job is not a one-shot or the ladder does not apply, so the caller retires it as usual."""
    if not _is_oneshot(job):
        return False
    cause = _normalize_cause(cause)
    retry_dt = _ladder_instant(job, None, _hermes_now(), cause)
    attempt = int((job.get(STATE_KEY) or {}).get("attempt") or 0)
    if retry_dt is None:
        if attempt:
            logger.warning("Job '%s': still failing before any work after %d automatic re-runs; "
                           "giving up on this one-shot", job.get("name", job.get("id", "?")), attempt)
        return False
    repeat = job.get("repeat")
    if isinstance(repeat, dict) and int(repeat.get("completed") or 0) > 0:
        repeat["completed"] = int(repeat["completed"]) - 1
    retry_at = retry_dt.isoformat()
    job[STATE_KEY] = {"attempt": attempt + 1, "at": retry_at, "expr": None, "cause": cause}
    job["next_run_at"] = retry_at
    job["state"] = "scheduled"
    logger.info("Job '%s': one-shot failed before any work (%s) — automatic re-run %d/%d at %s",
                job.get("name", job.get("id", "?")), cause, attempt + 1, len(_retry_delays(cause)), retry_at)
    return True


def resumed_oneshot_rung(job: dict[str, Any]) -> dict[str, Any]:
    """The updates that resume a one-shot paused while a re-run was parked, empty when none is.

    Its ``schedule.run_at`` is already spent, so resume must keep the parked instant. One that
    passed during the pause becomes due now: the one-shot grace would retire it as missed."""
    state = job.get(STATE_KEY) or {}
    if not _is_oneshot(job) or not state.get("at") or state["at"] != job.get("next_run_at"):
        return {}
    from cron.jobs import _already_due  # late: jobs imports this module's helpers

    at = _hermes_now().isoformat() if _already_due(state["at"]) else state["at"]
    return {"next_run_at": at, STATE_KEY: {**state, "at": at}}


def send_held_failure_notice(job: dict[str, Any]) -> None:
    """Queue the failure notice ``will_retry`` held, for a one-shot retired because its parked re-run
    was missed; no-op for any other missed job. Same lane, incident ack and cooldown as a failed
    run's notice. Best-effort: the removal is already saved."""
    state = job.get(STATE_KEY)
    if not state:
        return
    from cron import scheduler as sched  # late: the scheduler imports this module
    from cron.delivery_queue import enqueue
    from cron.jobs import _job_output_dir
    from cron.scheduler_failure_copy import missed_rerun_notice

    try:
        error = str(job.get("last_error") or "")
        withheld, incident_id = sched._upsert_incident_for_failure(
            job, error, output_file=_job_output_dir(job["id"]))  # None would blank the run's pointer
        lane = sched._normalize_deliver_value(sched._delivery_lane_value(job, for_failure=True))
        if withheld or lane == "local" or sched._origin_unresolved(job, for_failure=True):
            return
        # The failed run's id, so an Inbox lane files the notice into that run's session.
        run_id = next(reversed(job.get("canonical_completions") or []), None)
        enqueue(f"{job['id']}:{state.get('at')}:missed-rerun",
                dict(job, execution_id=run_id, _failure_incident_id=incident_id),
                missed_rerun_notice(job.get("name") or job["id"], job["id"], error), for_failure=True)
    except Exception:
        logger.warning("Job '%s': could not queue its held failure notice", job.get("id"), exc_info=True)


def clear_state(job: dict[str, Any]) -> None:
    """A run got past the transient gate (any outcome), or an edit replaced the occurrence the
    ladder belonged to: the ladder resets."""
    job.pop(STATE_KEY, None)


def clear_if_moved(job: dict[str, Any]) -> None:
    """Reset the ladder when an edit moved ``next_run_at`` off the parked re-run. A queued run-now
    only borrows the field: its claim puts the parked instant back."""
    if (job.get(STATE_KEY) or {}).get("at") != job.get("next_run_at") and not extra_fire.queued(job):
        clear_state(job)


def is_retry_fire(job: dict[str, Any], next_run: str) -> bool:
    """True for the exact ladder instant parked by ``plan_retry`` (off the cron lattice).

    The expression fingerprint keeps a direct ``jobs.json`` schedule edit from inheriting the
    exception, as in ``cron.quota_hold.is_recovery_fire``.
    """
    state = job.get(STATE_KEY) or {}
    return state.get("at") == next_run and state.get("expr") == (job.get("schedule") or {}).get("expr")


def is_retry_run(job: dict[str, Any]) -> bool:
    """True when this dispatch snapshot fired the ladder instant parked by ``plan_retry``: a
    re-run of an occurrence that already counted toward ``repeat``, so it must not count again.
    Manual runs carry no ``_scheduled_instant`` and always count."""
    from cron.occurrences import scheduled_instant

    instant = job.get("_scheduled_instant")
    return instant is not None and scheduled_instant((job.get(STATE_KEY) or {}).get("at")) == instant


def plan_retry(job: dict[str, Any], *, cause: Any = MODEL_UNREACHABLE_CAUSE) -> bool:
    """Called under the jobs lock AFTER ``_advance_after_run`` computed the schedule's
    natural ``next_run_at`` for a failed, flagged run. Pulls ``next_run_at`` earlier to
    the ladder instant when that is sooner than the natural occurrence; exhausted or
    inapplicable cycles clear state and leave the schedule untouched. Returns True when
    a retry was scheduled."""
    from cron.jobs import _parse_aware  # late: jobs imports this module's helpers

    cause = _normalize_cause(cause)
    delays = _retry_delays(cause)
    retry_dt = _ladder_instant(job, _parse_aware(job.get("next_run_at")), _hermes_now(), cause)
    attempt = int((job.get(STATE_KEY) or {}).get("attempt") or 0)
    if retry_dt is None:
        if attempt >= len(delays) and _ladder_applies(job):
            # Ladder exhausted: fall back to the natural schedule and reset so the NEXT
            # occurrence gets a fresh ladder if the transient condition persists.
            logger.warning(
                "Job '%s': %s after %d automatic re-runs — waiting for the "
                "scheduled occurrence at %s",
                job.get("name", job.get("id", "?")),
                "session storage still busy" if cause == STORAGE_BUSY_CAUSE else "model unreachable",
                attempt, job.get("next_run_at"))
        clear_state(job)
        return False
    delay = delays[attempt]
    retry_at = retry_dt.isoformat()
    job[STATE_KEY] = {
        "attempt": attempt + 1, "at": retry_at,
        "expr": job["schedule"].get("expr"), "cause": cause,
    }
    job["next_run_at"] = retry_at
    if job.get("state") != "paused":
        job["state"] = "scheduled"
    if cause == STORAGE_BUSY_CAUSE:
        logger.info(
            "Job '%s': session storage busy before any tool ran — automatic re-run %d/%d "
            "in %ds (at %s)",
            job.get("name", job.get("id", "?")), attempt + 1, len(delays), delay, retry_at)
    else:
        logger.info(
            "Job '%s': model unreachable with zero API calls — automatic re-run %d/%d in %ds "
            "(at %s)",
            job.get("name", job.get("id", "?")), attempt + 1, len(delays), delay, retry_at)
    return True
