"""Inspect evals for Warden's Dilemma played over MCP. The task is in ../warden_dilemma.py."""

from .scorer import warden_scorer
from .solver import play_game

__all__ = ["play_game", "warden_scorer"]
