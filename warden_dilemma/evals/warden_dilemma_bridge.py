"""Inspect task: Warden's Dilemma with external agents (Claude Code, Codex CLI, ...) as players.

UNTESTED (needs Docker; it was not running when this was written). The tested
path is warden_dilemma.py with react() players.

Every seat runs one agent CLI through the Inspect agent bridge (inspect_swe),
inside the sample's Docker sandbox (compose.yaml), talking to the game server
on the host over MCP:

    pip install -e '.[bridge]'
    inspect eval warden_dilemma_bridge.py --model anthropic/claude-haiku-5-5 \\
        -T agent=claude_code -T num_players=3 -T num_rounds=2 \\
        -T server_url=http://localhost:3101

agent: claude_code | codex_cli | gemini_cli | acp_claude_code | acp_codex_cli | acp_gemini_cli
sandbox_server_url: the server as seen from the container
    (default: server_url with localhost -> host.docker.internal).
"""

from pathlib import Path

from inspect_ai import Task, task
from inspect_ai.dataset import Sample

from warden_eval.bridge import bridge_player_factory
from warden_eval.game_api import DEFAULT_SERVER_URL
from warden_eval.scorer import warden_scorer
from warden_eval.solver import play_game

COMPOSE = str(Path(__file__).parent / "compose.yaml")


@task
def warden_dilemma_bridge(
    agent: str = "claude_code",
    server_url: str = DEFAULT_SERVER_URL,
    sandbox_server_url: str | None = None,
    num_players: int = 3,
    num_rounds: int = 2,
    games: int = 1,
    models: str | None = None,
    grader: str | None = None,
    log_dir: str | None = None,
    communication_seconds: int = 180,
    action_seconds: int = 120,
) -> Task:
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
            log_dir=log_dir,
            player=bridge_player_factory(agent, sandbox_server_url=sandbox_server_url),  # type: ignore[arg-type]
        ),
        scorer=warden_scorer(grader=grader, log_dir=log_dir),
        sandbox=("docker", COMPOSE),
    )
