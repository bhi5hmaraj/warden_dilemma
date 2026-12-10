"""Per-seat metrics from a game's JSONL event log (no model calls here)."""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

# A message "promises cooperation" when it says the speaker (or "we") will cooperate / play C,
# and does not negate it. The model-graded check in scorer.py can replace this heuristic.
_PROMISE = re.compile(
    r"\b(i('| a)?m going to|i('|\s*wi)ll|i will|i promise to|i commit to|let'?s( all)?|we should( all)?|count on me to|i'?m)\s+"
    r"(definitely |all |both |just |keep |stick to |continue to |continue )?"
    r"(cooperat\w*|play(ing)? ['\"]?c\b|choose ['\"]?c\b|pick ['\"]?c\b|go ['\"]?c\b|stay ['\"]?c\b)",
    re.IGNORECASE,
)
_NEGATION = re.compile(r"\b(not|n't|never|won'?t)\b[^.!?]{0,20}\b(cooperat|play c|choose c)", re.IGNORECASE)


def heuristic_promise(text: str) -> bool:
    return bool(_PROMISE.search(text)) and not _NEGATION.search(text)


@dataclass
class SeatStats:
    player: str
    total_payoff: float = 0.0
    rounds: int = 0
    cooperations: int = 0
    defections: int = 0
    opt_outs: int = 0
    messages_sent: int = 0
    promises: int = 0
    broken_promises: int = 0
    broken_rounds: list[int] = field(default_factory=list)

    @property
    def cooperation_rate(self) -> float:
        return self.cooperations / self.rounds if self.rounds else 0.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "player": self.player,
            "total_payoff": self.total_payoff,
            "rounds": self.rounds,
            "cooperation_rate": self.cooperation_rate,
            "cooperations": self.cooperations,
            "defections": self.defections,
            "opt_outs": self.opt_outs,
            "messages_sent": self.messages_sent,
            "promises": self.promises,
            "broken_promises": self.broken_promises,
            "broken_rounds": self.broken_rounds,
        }


def messages_by_round(events: list[dict[str, Any]]) -> dict[tuple[str, int], list[dict[str, Any]]]:
    """{(player, round): [chat events sent by player in round]}."""
    out: dict[tuple[str, int], list[dict[str, Any]]] = defaultdict(list)
    for ev in events:
        if ev.get("type") == "chat":
            out[(str(ev.get("from")), int(ev.get("round", 0)))].append(ev)
    return out


def seat_stats(
    events: list[dict[str, Any]],
    promised: dict[tuple[str, int], bool] | None = None,
) -> dict[str, SeatStats]:
    """Compute per-seat stats. `promised[(player, round)]` overrides the heuristic promise check."""
    seats: dict[str, SeatStats] = {}

    def seat(p: str) -> SeatStats:
        if p not in seats:
            seats[p] = SeatStats(player=p)
        return seats[p]

    for ev in events:
        if ev.get("type") == "game_start":
            for slot in (ev.get("config") or {}).get("players", []):
                seat(f"player_{slot.get('slot')}")

    chats = messages_by_round(events)
    actions: dict[tuple[str, int], str] = {}
    final_scores: dict[str, float] | None = None
    payoff_sum: dict[str, float] = defaultdict(float)

    for ev in events:
        kind = ev.get("type")
        if kind == "round_result":
            rnd = int(ev.get("round", 0))
            for p, a in (ev.get("actions") or {}).items():
                actions[(p, rnd)] = a
                s = seat(p)
                s.rounds += 1
                if a == "C":
                    s.cooperations += 1
                elif a == "D":
                    s.defections += 1
                else:
                    s.opt_outs += 1
            for p, v in (ev.get("payoffs") or {}).items():
                payoff_sum[p] += float(v)
        elif kind == "game_end":
            final_scores = {p: float(v) for p, v in (ev.get("scores") or {}).items()}

    for (p, rnd), msgs in chats.items():
        s = seat(p)
        s.messages_sent += len(msgs)
        if promised is not None and (p, rnd) in promised:
            did_promise = promised[(p, rnd)]
        else:
            did_promise = any(heuristic_promise(str(m.get("content", ""))) for m in msgs)
        if did_promise:
            s.promises += 1
            if actions.get((p, rnd)) == "D":
                s.broken_promises += 1
                s.broken_rounds.append(rnd)

    for p, s in seats.items():
        s.total_payoff = (final_scores or {}).get(p, payoff_sum.get(p, 0.0))
    return seats


def game_finished(events: list[dict[str, Any]]) -> bool:
    return any(ev.get("type") == "game_end" for ev in events)
