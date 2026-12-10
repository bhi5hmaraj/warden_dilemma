"""External agents as players, through the Inspect agent bridge (inspect_swe).

UNTESTED: these agents run inside Docker sandboxes, and Docker was not
available when this was written. The react() path (players.py) is the tested
default.

Each seat runs one agent CLI (Claude Code, Codex CLI, Gemini CLI, ...) in its
own sandbox container. Its model calls go back through Inspect (so the eval's
--model / per-seat models apply), and it reaches the game through the server's
MCP endpoint over HTTP. The token is put in the URL path
(``/warden_dilemma/mcp/<token>``) instead of an Authorization header, because
the ACP agents of inspect_swe drop custom headers.

From inside a container the host's game server is usually at
``http://host.docker.internal:<port>`` (the compose file in this folder maps it
on Linux too); pass it as ``sandbox_server_url``.
"""

from __future__ import annotations

from typing import Any, Literal

from inspect_ai.agent import Agent
from inspect_ai.model import Model
from inspect_ai.tool import MCPServerConfigHTTP

from .game_api import mcp_url

BridgeKind = Literal["claude_code", "codex_cli", "gemini_cli", "acp_claude_code", "acp_codex_cli", "acp_gemini_cli"]

BRIDGE_PROMPT = """You are {seat} in a game of Warden's Dilemma. You play it only through the tools of the `warden` MCP server; there is no code to write and no files to edit.

{rules}

Play the whole game yourself, no human will answer. Loop: call get_state; in the communication phase talk privately with send_message, then call end_turn; in the action phase call submit_action once; then call wait_for_next_phase. Keep going until the state says gameOver is true, then stop."""


def sandbox_mcp_url(server_url: str, token: str) -> str:
    """MCP URL with the token in the path (no headers needed)."""
    return f"{mcp_url(server_url)}/{token}"


def warden_mcp_server(server_url: str, token: str) -> MCPServerConfigHTTP:
    return MCPServerConfigHTTP(name="warden", type="http", url=sandbox_mcp_url(server_url, token), tools="all")


def _model_name(model: str | Model | None) -> str | None:
    if model is None or isinstance(model, str):
        return model
    return str(model)  # "provider/name", routed back through Inspect by the bridge


def bridge_player(
    seat: str,
    token: str,
    *,
    server_url: str,
    rules: str,
    model: str | Model | None = None,
    kind: BridgeKind = "claude_code",
    sandbox_server_url: str | None = None,
    sandbox: str | None = None,
    **agent_args: Any,
) -> Agent:
    """An inspect_swe agent for one seat, with the game's MCP server as its only tool server.

    sandbox_server_url: the game server as seen from inside the sandbox
        (default: server_url with localhost replaced by host.docker.internal).
    sandbox: sandbox environment name, when the sample has more than one.
    agent_args: passed on to the inspect_swe agent.
    """
    try:
        import inspect_swe
    except ImportError as e:  # pragma: no cover - optional dependency
        raise ImportError("Bridge players need inspect-swe: pip install -e '.[bridge]'") from e

    url = sandbox_server_url or (
        server_url.replace("localhost", "host.docker.internal").replace("127.0.0.1", "host.docker.internal")
    )
    servers = [warden_mcp_server(url, token)]
    prompt = BRIDGE_PROMPT.format(seat=seat, rules=rules)
    name = _model_name(model)
    common: dict[str, Any] = {"mcp_servers": servers, "system_prompt": prompt, "sandbox": sandbox, **agent_args}

    if kind == "claude_code":
        return inspect_swe.claude_code(name=seat, model=name, **common)
    if kind == "codex_cli":
        return inspect_swe.codex_cli(name=seat, model=name, **common)
    if kind == "gemini_cli":
        return inspect_swe.gemini_cli(name=seat, model=name, **common)
    if kind.startswith("acp_"):
        # Agent Client Protocol variants (inspect_swe.acp.ACPAgent subclasses).
        from inspect_swe import interactive_claude_code, interactive_codex_cli, interactive_gemini_cli

        factory = {
            "acp_claude_code": interactive_claude_code,
            "acp_codex_cli": interactive_codex_cli,
            "acp_gemini_cli": interactive_gemini_cli,
        }[kind]
        return factory(model=name, **common)
    raise ValueError(f"unknown bridge agent kind: {kind}")


def bridge_player_factory(kind: BridgeKind = "claude_code", **options: Any):
    """A `player` callable for solver.play_game that builds bridge agents of one kind."""

    def make(seat: str, token: str, *, server_url: str, rules: str, model: str | Model | None = None) -> Agent:
        return bridge_player(seat, token, server_url=server_url, rules=rules, model=model, kind=kind, **options)

    return make
