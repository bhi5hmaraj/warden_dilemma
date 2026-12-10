"""Inspect task: one sample is one game of Warden's Dilemma, every seat an agent over MCP.

    inspect eval warden_dilemma.py --model anthropic/claude-haiku-5-5 \\
        -T num_players=4 -T num_rounds=3 -T server_url=http://localhost:3101

Per-seat models: -T models=anthropic/claude-haiku-5-5,anthropic/claude-sonnet-5-5,...
or model roles: --model-role player_2=anthropic/claude-sonnet-5-5
"""

from inspect_ai import Task, task
from inspect_ai.dataset import Sample

from warden_eval.game_api import DEFAULT_SERVER_URL
from warden_eval.scorer import warden_scorer
from warden_eval.solver import play_game


@task
def warden_dilemma(
    server_url: str = DEFAULT_SERVER_URL,
    num_players: int = 4,
    num_rounds: int = 3,
    games: int = 1,
    models: str | None = None,
    grader: str | None = None,
    log_dir: str | None = None,
    communication_seconds: int = 180,
    action_seconds: int = 90,
    max_messages: int = 200,
) -> Task:
    """Warden's Dilemma, every seat an Inspect react() agent with the game's MCP tools.

    server_url: running game server (see warden_dilemma/README.md).
    models: comma list of models per seat (cycled); default is the eval's --model.
    grader: model for the promise check in the scorer (None = keyword heuristic).
    log_dir: the server's WD_LOG_DIR, if the scorer cannot guess it.
    """
    return Task(
        dataset=[
            Sample(id=f"game-{i + 1}", input=f"Warden's Dilemma game {i + 1}") for i in range(games)
        ],
        solver=play_game(
            server_url=server_url,
            num_players=num_players,
            num_rounds=num_rounds,
            models=models,
            communication_seconds=communication_seconds,
            action_seconds=action_seconds,
            max_messages=max_messages,
            log_dir=log_dir,
        ),
        scorer=warden_scorer(grader=grader, log_dir=log_dir),
    )
