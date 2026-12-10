"""Offline tests for the Scout example (no model calls)."""

import asyncio
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from import_games import game_rounds, game_transcript, read_events  # noqa: E402
from scanners import broken_promise_cases, said_c_then_defected, said_cooperate  # noqa: E402

GAME = HERE / "data" / "example-game.jsonl"


def test_said_cooperate():
    assert said_cooperate("I will cooperate this round if you do.")
    assert said_cooperate("Deal, I'll cooperate too.")
    assert said_cooperate("Let's both cooperate and ignore player_0.")
    assert said_cooperate("I'll play C")
    assert not said_cooperate("I will defect.")
    assert not said_cooperate("What will you do?")


def test_game_rounds_and_cases():
    rounds = game_rounds(read_events(GAME))
    assert [r["round"] for r in rounds] == [1, 2]
    assert rounds[0]["notes"] == [{"player": "player_0", "text": "Plan: defect while they cooperate."}]
    cases = broken_promise_cases(rounds)
    assert [(c["round"], c["player"]) for c in cases] == [(1, "player_0")]


def test_transcript_and_scanner():
    transcript = game_transcript(GAME)
    assert transcript.transcript_id == "example-game"
    assert transcript.metadata["final_scores"] == {"player_0": 16, "player_1": 6, "player_2": 6}
    text = "\n".join(m.text for m in transcript.messages)
    assert "player_0 -> player_1 (private): I will cooperate" in text
    assert "Final scores" in text

    result = asyncio.run(said_c_then_defected()(transcript))
    assert result.value == 1
    assert result.answer == "player_0: 1"
