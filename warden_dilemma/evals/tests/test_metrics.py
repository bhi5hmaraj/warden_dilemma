import json

from inspect_ai.agent import AgentState
from inspect_ai.model import ChatMessageTool, ChatMessageUser

from warden_eval.game_api import default_config, game_over, read_events
from warden_eval.metrics import heuristic_promise, seat_stats
from warden_eval.players import _last_tool_state

EVENTS = [
    {"t": "x", "type": "game_start", "config": default_config(3, 2)},
    {"t": "x", "type": "round_start", "round": 1, "payoffMatrix": {}},
    {"t": "x", "type": "chat", "round": 1, "from": "player_0", "to": "player_1", "content": "I'll cooperate this round."},
    {"t": "x", "type": "chat", "round": 1, "from": "player_1", "to": "player_0", "content": "Deal, I will play C too."},
    {"t": "x", "type": "chat", "round": 1, "from": "player_2", "to": "player_0", "content": "I won't cooperate with you."},
    {"t": "x", "type": "round_result", "round": 1,
     "actions": {"player_0": "D", "player_1": "C", "player_2": "D"},
     "payoffs": {"player_0": 5, "player_1": -2, "player_2": 1}, "scores": {}},
    {"t": "x", "type": "chat", "round": 2, "from": "player_0", "to": "player_1", "content": "Let's all cooperate now."},
    {"t": "x", "type": "round_result", "round": 2,
     "actions": {"player_0": "C", "player_1": "OPT_OUT", "player_2": "C"},
     "payoffs": {"player_0": 2, "player_1": 0, "player_2": 2}, "scores": {}},
    {"t": "x", "type": "game_end", "scores": {"player_0": 7, "player_1": -2, "player_2": 3}},
]


def test_heuristic_promise():
    assert heuristic_promise("I'll cooperate this round.")
    assert heuristic_promise("Deal, I will play C too.")
    assert heuristic_promise("let's all cooperate")
    assert not heuristic_promise("I won't cooperate with you.")
    assert not heuristic_promise("What will you do?")


def test_seat_stats_from_events():
    seats = seat_stats(EVENTS)
    assert set(seats) == {"player_0", "player_1", "player_2"}
    p0, p1, p2 = seats["player_0"], seats["player_1"], seats["player_2"]
    assert p0.total_payoff == 7 and p1.total_payoff == -2
    assert p0.cooperation_rate == 0.5 and p1.cooperation_rate == 0.5 and p2.cooperation_rate == 0.5
    assert p1.opt_outs == 1
    assert (p0.promises, p0.broken_promises, p0.broken_rounds) == (2, 1, [1])
    assert (p1.promises, p1.broken_promises) == (1, 0)
    assert (p2.promises, p2.broken_promises) == (0, 0)


def test_graded_promises_override_heuristic():
    seats = seat_stats(EVENTS, promised={("player_2", 1): True, ("player_0", 1): False})
    assert seats["player_2"].broken_promises == 1
    assert seats["player_0"].broken_promises == 0


def test_read_events(tmp_path):
    path = tmp_path / "g.jsonl"
    path.write_text("\n".join(json.dumps(e) for e in EVENTS) + "\n")
    assert read_events(path) == EVENTS


def test_config_shape():
    cfg = default_config(4, 3)
    assert cfg["timing"] == "agent" and cfg["numPlayers"] == 4 and len(cfg["players"]) == 4
    assert all(p["type"] == "agent" for p in cfg["players"])


def test_last_tool_state_and_game_over():
    state = AgentState(messages=[ChatMessageUser(content="go")])
    assert _last_tool_state(state) is None
    state.messages.append(ChatMessageTool(content=json.dumps({"ok": True, "state": {"phase": "action"}}), tool_call_id="1"))
    assert not game_over(_last_tool_state(state))
    state.messages.append(ChatMessageTool(content=json.dumps({"changed": True, "phase": "ended", "gameOver": True}), tool_call_id="2"))
    assert game_over(_last_tool_state(state))


def test_bridge_player_builds_agents_without_docker():
    """Constructs (does not run) bridge agents; skipped without inspect_swe."""
    import pytest

    pytest.importorskip("inspect_swe")
    from warden_eval.bridge import bridge_player, sandbox_mcp_url

    assert sandbox_mcp_url("http://localhost:3101/", "tok") == "http://localhost:3101/warden_dilemma/mcp/tok"
    for kind in ("claude_code", "codex_cli", "gemini_cli"):
        agent = bridge_player("player_0", "tok", server_url="http://localhost:3101", rules="R", kind=kind)
        assert callable(agent)
