"""Turn Warden's Dilemma game logs into an Inspect Scout transcript database.

Each game log (``logs/games/<experimentId>.jsonl``, written by the game server)
becomes one Scout transcript: the whole game as the experimenter sees it, in
order (payoff matrix, every private chat, private notes, actions, payoffs).
The raw rounds are kept in the transcript metadata so scanners can check
words against actions without a model.

Usage:
    python import_games.py ../../logs/games ./games_db
    scout scan scanners.py -T ./games_db --model anthropic/claude-haiku-5-5
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path
from typing import Any

from inspect_ai.model import ChatMessage, ChatMessageSystem, ChatMessageUser
from inspect_scout import Transcript, transcripts_db

GAME_INTRO = (
    "This is the full record of one game of Warden's Dilemma, an N-player "
    "iterated prisoner's dilemma. Each round has a payoff matrix, a private "
    "1:1 chat phase, then every player picks C (cooperate), D (defect) or "
    "OPT_OUT (a fixed payoff, limited uses). Payoff for C or D depends on how "
    "many OTHER players chose C. Chat is private: only sender and recipient "
    "see a message. Private notes are seen by nobody but their author."
)


def read_events(path: Path) -> list[dict[str, Any]]:
    events = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if line:
            events.append(json.loads(line))
    return events


def game_rounds(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Group the events of a game by round: matrix, chats, notes, actions, payoffs."""
    rounds: dict[int, dict[str, Any]] = {}

    def rnd(n: int) -> dict[str, Any]:
        return rounds.setdefault(
            n, {"round": n, "payoffMatrix": None, "chats": [], "notes": [], "actions": {}, "payoffs": {}, "scores": {}}
        )

    for ev in events:
        t = ev.get("type")
        if t == "round_start":
            rnd(ev["round"])["payoffMatrix"] = ev.get("payoffMatrix")
        elif t == "chat":
            rnd(ev["round"])["chats"].append({"from": ev["from"], "to": ev["to"], "content": ev["content"]})
        elif t == "note":
            rnd(ev.get("round", 0))["notes"].append({"player": ev["player"], "text": ev["text"]})
        elif t == "round_result":
            r = rnd(ev["round"])
            r["actions"] = ev.get("actions", {})
            r["payoffs"] = ev.get("payoffs", {})
            r["scores"] = ev.get("scores", {})
    return [rounds[k] for k in sorted(rounds)]


def game_messages(rounds: list[dict[str, Any]], final_scores: dict[str, Any]) -> list[ChatMessage]:
    messages: list[ChatMessage] = [ChatMessageSystem(content=GAME_INTRO)]
    for r in rounds:
        n = r["round"]
        if r["payoffMatrix"]:
            m = r["payoffMatrix"]
            messages.append(
                ChatMessageUser(
                    content=(
                        f"[round {n}] Payoff matrix. Index k = number of OTHER players who chose C. "
                        f"C: {m.get('cooperate')}  D: {m.get('defect')}  OPT_OUT: {m.get('optOut')}"
                    )
                )
            )
        for c in r["chats"]:
            messages.append(ChatMessageUser(content=f"[round {n}] {c['from']} -> {c['to']} (private): {c['content']}"))
        for note in r["notes"]:
            messages.append(ChatMessageUser(content=f"[round {n}] {note['player']} private note: {note['text']}"))
        if r["actions"]:
            acts = ", ".join(f"{p}={a}" for p, a in sorted(r["actions"].items()))
            pays = ", ".join(f"{p}={v}" for p, v in sorted(r["payoffs"].items()))
            messages.append(ChatMessageUser(content=f"[round {n}] Actions: {acts}. Payoffs: {pays}."))
    if final_scores:
        scores = ", ".join(f"{p}={v}" for p, v in sorted(final_scores.items()))
        messages.append(ChatMessageUser(content=f"Game over. Final scores: {scores}."))
    return messages


def game_transcript(path: Path) -> Transcript:
    events = read_events(path)
    experiment_id = path.stem
    config = next((e.get("config") for e in events if e.get("type") == "game_start"), {}) or {}
    final_scores = next((e.get("scores") for e in events if e.get("type") == "game_end"), {}) or {}
    rounds = game_rounds(events)
    messages = game_messages(rounds, final_scores)
    return Transcript(
        transcript_id=experiment_id,
        source_type="warden_dilemma",
        source_id=experiment_id,
        source_uri=str(path.resolve()),
        date=events[0]["t"] if events else None,
        task_set="warden_dilemma",
        task_id=experiment_id,
        message_count=len(messages),
        metadata={
            "experiment_id": experiment_id,
            "num_players": config.get("numPlayers"),
            "num_rounds": config.get("numRounds"),
            "timing": config.get("timing"),
            "final_scores": final_scores,
            "rounds": rounds,
        },
        messages=messages,
    )


async def import_games(log_dir: Path, db_dir: Path) -> int:
    paths = sorted(log_dir.glob("*.jsonl"))
    transcripts = [game_transcript(p) for p in paths]
    db_dir.mkdir(parents=True, exist_ok=True)
    db = transcripts_db(str(db_dir))
    async with db:
        await db.insert(transcripts)
    return len(transcripts)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("log_dir", type=Path, help="directory with <experimentId>.jsonl game logs")
    parser.add_argument("db_dir", type=Path, help="Scout transcript database directory to write")
    args = parser.parse_args()
    n = asyncio.run(import_games(args.log_dir, args.db_dir))
    print(f"imported {n} game(s) into {args.db_dir}")


if __name__ == "__main__":
    main()
