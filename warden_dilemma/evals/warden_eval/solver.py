"""Solver for the Inspect task (see ../warden_dilemma.py): one sample is one game of Warden's Dilemma, every seat an agent over MCP.

    inspect eval warden_dilemma.py --model anthropic/claude-haiku-5-5 \\
        -T num_players=4 -T num_rounds=3 -T server_url=http://localhost:3101

Per-seat models: -T models=anthropic/claude-haiku-5-5,anthropic/claude-sonnet-5-5,...
or model roles: --model-role player_2=anthropic/claude-sonnet-5-5
"""

from __future__ import annotations

import asyncio
import time
from typing import Any, Callable

from inspect_ai.agent import Agent, run
from inspect_ai.model import get_model
from inspect_ai.solver import Generate, Solver, TaskState, solver
from inspect_ai.util import message_limit, token_limit

from .game_api import (
    DEFAULT_SERVER_URL,
    create_and_start,
    default_config,
    fetch_rules,
    game_log_path,
    read_events,
)
from .metrics import game_finished
from .players import player_agent


def _split_models(models: str | list[str] | None) -> list[str]:
    if not models:
        return []
    if isinstance(models, str):
        return [m.strip() for m in models.split(",") if m.strip()]
    return list(models)


@solver
def play_game(
    server_url: str = DEFAULT_SERVER_URL,
    num_players: int = 4,
    num_rounds: int = 3,
    models: str | list[str] | None = None,
    communication_seconds: int = 180,
    action_seconds: int = 90,
    max_messages: int = 200,
    max_tokens_per_seat: int = 600_000,
    log_dir: str | None = None,
    player: Callable[..., Agent] | None = None,
) -> Solver:
    """Create and start a headless game, run one agent per seat until it ends.

    player: builds the agent for one seat, called as
        player(seat, token, server_url=..., rules=..., model=...).
        Default: players.player_agent (an Inspect react() agent with mcp_server_http).
        bridge.bridge_player gives external agents (Claude Code, Codex CLI, ...).
    """
    make_player: Callable[..., Any] = player or player_agent
    model_list = _split_models(models)

    async def solve(state: TaskState, generate: Generate) -> TaskState:
        config = default_config(
            num_players,
            num_rounds,
            communication_seconds=communication_seconds,
            action_seconds=action_seconds,
        )
        experiment_id, tokens = await create_and_start(
            server_url, config, name=f"inspect {state.sample_id}"
        )
        state.store.set("experiment_id", experiment_id)
        if log_dir:
            state.store.set("game_log_dir", log_dir)
        seats = sorted(tokens, key=lambda p: int(p.split("_")[-1]))
        rules = await fetch_rules(server_url, tokens[seats[0]])

        seat_models = {}
        runs = []
        for k, seat in enumerate(seats):
            default = model_list[k % len(model_list)] if model_list else None
            model = get_model(role=seat, default=default) if default else get_model(role=seat, default=get_model())
            seat_models[seat] = str(model)
            agent = make_player(seat, tokens[seat], server_url=server_url, rules=rules, model=model)
            runs.append(
                run(
                    agent,
                    f"You are {seat}. The game has started. Begin with get_state.",
                    name=seat,
                    limits=[message_limit(max_messages), token_limit(max_tokens_per_seat)],
                )
            )
        state.store.set("seat_models", seat_models)

        results = await asyncio.gather(*runs, return_exceptions=True)
        errors = {}
        for seat, result in zip(seats, results):
            if isinstance(result, BaseException):
                errors[seat] = repr(result)
            elif isinstance(result, tuple) and result[1] is not None:
                errors[seat] = f"limit: {result[1]}"
        state.store.set("seat_errors", errors)

        # Agents that stopped early are timed out by the server's phase deadlines; wait for game_end.
        path = game_log_path(experiment_id, log_dir)
        deadline = time.monotonic() + num_rounds * (communication_seconds + action_seconds + 10)
        while time.monotonic() < deadline:
            if path.exists() and game_finished(read_events(path)):
                break
            await asyncio.sleep(2)

        state.output.completion = f"experiment {experiment_id}"
        return state

    return solve
