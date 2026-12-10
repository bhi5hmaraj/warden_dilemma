"""One Inspect react() agent per seat, playing through the game's MCP server."""

from __future__ import annotations

import json
from typing import Any

from inspect_ai.agent import Agent, AgentPrompt, AgentState, react
from inspect_ai.model import ChatMessageTool, CompactionEdit, Model
from inspect_ai.tool import mcp_server_http

from .game_api import fetch_state, game_over, mcp_url

PLAYER_PROMPT = """You are {seat} in a game of Warden's Dilemma, played through tools.

{rules}

No human is watching this conversation, so play the whole game yourself. The other seats are other agents: in the communication phase you can talk to each of them privately with send_message, and their messages to you show up in the state. Loop: read the state, act if the phase allows it (send_message + end_turn in communication, submit_action in action), then call wait_for_next_phase. Keep messages short. Stop only when the state says gameOver is true."""

CONTINUE_PROMPT = (
    "The game is not over yet. Call wait_for_next_phase (or get_state) and keep playing "
    "until gameOver is true."
)


def _last_tool_state(state: AgentState) -> dict[str, Any] | None:
    """The game state carried by the most recent tool result, if it parses."""
    for msg in reversed(state.messages):
        if isinstance(msg, ChatMessageTool):
            try:
                data = json.loads(msg.text)
            except (ValueError, TypeError):
                return None
            if isinstance(data, dict):
                inner = data.get("state")
                return inner if isinstance(inner, dict) else data
            return None
    return None


def player_agent(
    seat: str,
    token: str,
    *,
    server_url: str,
    rules: str,
    model: str | Model | None = None,
    compaction_tokens: int = 16_000,
) -> Agent:
    """A react() agent bound to one seat. It ends when the game ends."""
    server = mcp_server_http(
        name=f"warden_{seat}",
        url=mcp_url(server_url),
        authorization=token,
        timeout=30,
        sse_read_timeout=180,  # wait_for_next_phase blocks up to 120 s
    )

    async def on_continue(state: AgentState) -> bool | str:
        last = _last_tool_state(state)
        if last is not None and game_over(last):
            return False
        if state.output.message.tool_calls:
            return True
        try:
            if game_over(await fetch_state(server_url, token)):
                return False
        except Exception:  # noqa: BLE001 - a dead server should end the agent, not crash the eval
            return False
        return CONTINUE_PROMPT

    return react(
        name=seat,
        description=f"Warden's Dilemma player {seat}",
        prompt=AgentPrompt(
            instructions=PLAYER_PROMPT.format(seat=seat, rules=rules),
            assistant_prompt=None,
            submit_prompt=None,
        ),
        tools=[server],
        model=model,
        submit=False,
        on_continue=on_continue,
        # drop old tool results (states are long and each new one repeats the history)
        compaction=CompactionEdit(threshold=compaction_tokens, keep_tool_uses=4, memory=False),
    )
