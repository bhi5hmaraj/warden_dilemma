import { describe, expect, it } from 'vitest';
import { scriptedMove } from '../src/services/strategies.service';

describe('scripted strategies', () => {
  it('tit for tat opens with C and follows the majority of the others', () => {
    expect(scriptedMove('tit_for_tat', [], 'p0')).toBe('C');
    expect(scriptedMove('tit_for_tat', [{ p0: 'C', p1: 'D', p2: 'D' }], 'p0')).toBe('D');
    expect(scriptedMove('tit_for_tat', [{ p0: 'D', p1: 'C', p2: 'D' }], 'p0')).toBe('C');
    expect(scriptedMove('tit_for_tat', [{ p0: 'C', p1: 'OPT_OUT', p2: 'D' }], 'p0')).toBe('D');
  });

  it('grudger cheats forever after anyone cheats', () => {
    expect(scriptedMove('grim_trigger', [{ p0: 'C', p1: 'C' }], 'p0')).toBe('C');
    expect(scriptedMove('grim_trigger', [{ p0: 'C', p1: 'D' }, { p0: 'D', p1: 'C' }], 'p0')).toBe('D');
    expect(scriptedMove('grim_trigger', [{ p0: 'D', p1: 'C' }], 'p0')).toBe('C');
  });

  it('fixed and random strategies', () => {
    expect(scriptedMove('always_cooperate', [{ p1: 'D' }], 'p0')).toBe('C');
    expect(scriptedMove('always_defect', [], 'p0')).toBe('D');
    expect(scriptedMove('random', [], 'p0', () => 0.2)).toBe('C');
    expect(scriptedMove('random', [], 'p0', () => 0.8)).toBe('D');
  });
});
