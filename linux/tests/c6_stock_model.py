"""Finite transition model for the #46 recovery transaction.

The transition relation is deliberately independent of the shell and C.
A state represents an abstract host boot epoch. Every possible action is
enumerated, including an externally forced power cut. A timeout does not
mean that an END request failed to commit. This is a safety model, not a
model of SDIO electrical behavior or a proof of implementation refinement.
"""
from collections import deque
from dataclasses import dataclass, replace

CHUNKS = 3
MUTATIONS = (
    "unvalidated_arm", "double_arm", "reset_during_ota",
    "early_end", "lost_end_is_ack", "ack_is_verified",
    "release_on_timeout", "cancel_writing", "power_cut_is_verified",
)


@dataclass(frozen=True)
class State:
    phase: str = "idle"
    owner: str = "none"
    reservation: bool = False
    valid: bool = False
    confirmed: bool = False
    arms: int = 0
    sent: int = 0
    end_issued: bool = False
    end_ack: bool = False
    stock_wifi: bool = False
    conflict: bool = False


def transitions(s, mutant=None):
    """All successors; a caller loss may leave the durable-in-boot reservation."""
    if s.phase == "power_lost":
        return
    if s.owner == "none" and not s.reservation:
        yield "network acquires", replace(s, owner="network")
    if s.owner == "network":
        yield "network completes", replace(s, owner="none")
    if s.phase == "idle" and s.owner == "none" and not s.reservation:
        for valid in (False, True):
            for confirmed in (False, True):
                if valid and confirmed or mutant == "unvalidated_arm":
                    yield "reserve", replace(
                        s, phase="reserved", owner="recovery", reservation=True,
                        valid=valid, confirmed=confirmed,
                    )
    if s.phase == "reserved":
        yield "stage and quiesce", replace(s, phase="ready")
        yield "stage fails", replace(s, phase="failed")
    if s.phase == "ready":
        yield "arm", replace(s, phase="armed", arms=s.arms + 1)
    if s.phase == "armed":
        yield "boot event", replace(s, phase="writing")
        yield "cancel before boot event", replace(s, phase="cancelled")
        yield "boot event missing", replace(s, phase="uncertain")
    if s.phase == "writing":
        if s.sent < CHUNKS:
            yield "write ACK", replace(s, sent=s.sent + 1)
        if s.sent == CHUNKS or mutant == "early_end":
            yield "send END", replace(s, phase="end_wait", end_issued=True)
        yield "write error", replace(s, phase="failed")
        yield "caller timeout", replace(
            s, phase="writing", owner="none",
            reservation=mutant != "release_on_timeout",
        )
        if mutant == "cancel_writing":
            yield "cancel while writing", replace(s, phase="cancelled")
    if s.phase == "end_wait":
        yield "END ACK", replace(s, phase="acked", end_ack=True)
        yield "END NACK or lost reply", replace(
            s, phase="acked" if mutant == "lost_end_is_ack" else "uncertain"
        )
        yield "caller timeout", replace(
            s, owner="none", reservation=mutant != "release_on_timeout"
        )
    if s.phase in ("acked", "uncertain"):
        yield "stock P4 Wi-Fi actually verified", replace(
            s, phase="verified", stock_wifi=True
        )
        if mutant == "ack_is_verified" and s.phase == "acked":
            yield "mistake ACK for boot", replace(s, phase="verified")
    if s.reservation and s.owner == "recovery":
        yield "caller dies", replace(s, owner="none")
    if mutant == "double_arm" and s.arms == 1:
        yield "arm again", replace(s, arms=2)
    if mutant == "reset_during_ota" and s.phase in ("armed", "writing", "end_wait"):
        yield "watchdog network reset", replace(s, conflict=True)
    if s.reservation:
        # The physical interruption terminates this host epoch. No automatic
        # retry is modeled; boot slot / outcome remains unknown to Linux.
        yield "physical power cut", replace(
            s, phase="verified" if mutant == "power_cut_is_verified" else "power_lost",
            owner="none",
        )


def invariant(s):
    if not 0 <= s.sent <= CHUNKS or s.arms > 1:
        return "BoundedTransferAndAtMostOneArm"
    if s.arms and not (s.valid and s.confirmed):
        return "OnlyVerifiedInputAndExplicitConsent"
    if s.phase in ("armed", "writing", "end_wait") and (
        not s.reservation or s.owner == "network" or s.conflict
    ):
        return "ExclusiveSDIOUntilReboot"
    if s.end_issued and s.sent != CHUNKS:
        return "NoEndBeforeAllChunksAcknowledged"
    if s.phase == "acked" and not (s.end_issued and s.end_ack):
        return "NoFalseEndAcknowledgement"
    if s.phase == "verified" and not s.stock_wifi:
        return "NoFalseStockBootSuccess"
    if s.phase == "cancelled" and s.sent:
        return "CancelOnlyBeforeTransfer"
    return None


def check(mutant=None):
    """BFS; return first counterexample (shortest trace), or full state count."""
    initial = State()
    paths = {initial: ()}
    queue = deque([initial])
    edges = 0
    while queue:
        s = queue.popleft()
        error = invariant(s)
        if error:
            return len(paths), edges, (error, paths[s])
        for action, next_state in transitions(s, mutant):
            edges += 1
            if next_state not in paths:
                paths[next_state] = paths[s] + (action,)
                queue.append(next_state)
    return len(paths), edges, None
