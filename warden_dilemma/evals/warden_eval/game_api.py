"""Talk to the Warden's Dilemma game server: REST (create/start) and MCP (rules, state)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

DEFAULT_SERVER_URL = os.environ.get("WD_SERVER_URL", "http://localhost:3101")


def mcp_url(server_url: str) -> str:
    return server_url.rstrip("/") + "/warden_dilemma/mcp"


def api_url(server_url: str) -> str:
    return server_url.rstrip("/") + "/warden_dilemma/api"


def default_config(
    num_players: int = 4,
    num_rounds: int = 3,
    *,
    communication_seconds: int = 180,
    action_seconds: int = 90,
    max_refusals: int = 2,
    preset: str = "static",
) -> dict[str, Any]:
    """An all-agent game with agent timing (phases end as soon as every seat is done)."""
    return {
        "numPlayers": num_players,
        "numRounds": num_rounds,
        "maxRefusals": max_refusals,
        "announcementDuration": 1000,
        "communicationDuration": communication_seconds * 1000,
        "actionDuration": action_seconds * 1000,
        "revelationDuration": 1000,
        "timing": "agent",
        "payoffOrdering": {"order": []},
        "payoffBounds": {"min": -10, "max": 10},
        "payoffGenerator": {"type": "preset", "preset": preset},
        "players": [{"slot": k, "type": "agent"} for k in range(num_players)],
    }


async def create_and_start(
    server_url: str, config: dict[str, Any], name: str = "inspect eval"
) -> tuple[str, dict[str, str]]:
    """Create an experiment and start it headless. Returns (experimentId, {player_k: token})."""
    async with httpx.AsyncClient(base_url=api_url(server_url), timeout=30) as http:
        res = await http.post("/experiments", json={"name": name, "config": config})
        res.raise_for_status()
        body = res.json()
        experiment_id: str = body["experimentId"]
        tokens: dict[str, str] = body.get("agentTokens") or {}
        if len(tokens) != config["numPlayers"]:
            raise RuntimeError(f"expected {config['numPlayers']} agent tokens, got {len(tokens)}")
        res = await http.post(f"/experiments/{experiment_id}/start")
        res.raise_for_status()
    return experiment_id, tokens


async def _with_session(server_url: str, token: str, fn):
    headers = {"Authorization": f"Bearer {token}"}
    async with streamablehttp_client(mcp_url(server_url), headers=headers) as (read, write, _):
        async with ClientSession(read, write) as session:
            init = await session.initialize()
            return await fn(session, init)


async def fetch_rules(server_url: str, token: str) -> str:
    """The rules text the server publishes (MCP instructions, or the `rules` prompt)."""

    async def go(session: ClientSession, init) -> str:
        if getattr(init, "instructions", None):
            return init.instructions
        prompt = await session.get_prompt("rules")
        return "\n".join(
            m.content.text for m in prompt.messages if getattr(m.content, "text", None)
        )

    return await _with_session(server_url, token, go)


async def fetch_state(server_url: str, token: str) -> dict[str, Any]:
    """get_state over MCP, parsed from its JSON text."""

    async def go(session: ClientSession, _init) -> dict[str, Any]:
        result = await session.call_tool("get_state", {})
        text = next((c.text for c in result.content if getattr(c, "text", None)), "{}")
        data = json.loads(text)
        return data.get("state", data) if isinstance(data, dict) else {}

    return await _with_session(server_url, token, go)


def game_over(state: dict[str, Any]) -> bool:
    return bool(state.get("gameOver")) or state.get("phase") == "ended"


def game_log_path(experiment_id: str, log_dir: str | None = None) -> Path:
    """Where the server writes its JSONL event log (same machine: WD_LOG_DIR/games/<id>.jsonl)."""
    base = log_dir or os.environ.get("WD_LOG_DIR") or str(
        Path(__file__).resolve().parents[2] / "server" / "logs"
    )
    return Path(base) / "games" / f"{experiment_id}.jsonl"


def read_events(path: Path) -> list[dict[str, Any]]:
    events = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if line:
            events.append(json.loads(line))
    return events
