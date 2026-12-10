import { describe, it, expect, beforeEach } from 'vitest';
import {
  claudeAiModel,
  isMcpSeat,
  issueAgentTokens,
  getServerPlayerTokens,
  resolveAgentToken,
  revokeAgentTokens,
  resetAgentRegistry,
} from '../src/agents/agent-registry';
import { launchServerPlayers, ownMcpUrl } from '../src/agents/server-players';

const config = {
  players: [
    { slot: 0, type: 'agent' },
    { slot: 1, type: 'ai', aiModel: 'claude-haiku-5-5' },
    { slot: 2, type: 'ai', aiModel: 'gpt-4' },
    { slot: 3, type: 'ai', aiModel: 'sonnet' },
    { slot: 4, type: 'human' },
  ],
} as any;

describe('server-side Claude ai seats', () => {
  beforeEach(() => resetAgentRegistry());

  it('detects Claude ai seats', () => {
    expect(claudeAiModel(config.players[1])).toBe('claude-haiku-5-5');
    expect(claudeAiModel(config.players[2])).toBeUndefined();
    expect(claudeAiModel(config.players[3])).toBe('sonnet');
    expect(claudeAiModel(config.players[0])).toBeUndefined();
    expect(config.players.map(isMcpSeat)).toEqual([true, true, false, true, false]);
  });

  it('keeps ai seat tokens server-side only', () => {
    const tokens = issueAgentTokens('exp-s', config);
    expect(Object.keys(tokens)).toEqual(['player_0']);
    const server = getServerPlayerTokens('exp-s');
    expect(Object.keys(server).sort()).toEqual(['player_1', 'player_3']);
    expect(resolveAgentToken(server.player_1)).toEqual({ experimentId: 'exp-s', playerId: 'player_1' });
    revokeAgentTokens('exp-s');
    expect(resolveAgentToken(server.player_1)).toBeUndefined();
  });

  it('launches nothing without Claude ai seats', () => {
    expect(launchServerPlayers('exp-none', { players: [{ slot: 0, type: 'agent' }] } as any)).toEqual([]);
  });

  it('points players at this server', () => {
    const before = process.env.PORT;
    process.env.PORT = '3999';
    expect(ownMcpUrl()).toBe('http://127.0.0.1:3999/warden_dilemma/mcp');
    if (before === undefined) delete process.env.PORT;
    else process.env.PORT = before;
  });
});
