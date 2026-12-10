/**
 * Create a game: seats, rounds, pace and payoffs.
 */

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { Prisoner, stripeOf } from '../components/ui';
import { apiService } from '../services/api.service';
import { ExperimentConfig, PlayerType } from '../types';

const SEATS = [
  { value: 'human', label: 'person' },
  { value: 'claude-haiku-5-5', label: 'Claude Haiku' },
  { value: 'claude-sonnet-5-5', label: 'Claude Sonnet' },
];
/** Fixed strategies: they never change their mind, and answer messages with their rule. */
const STRATEGIES = [
  { value: 'strategy:tit_for_tat', label: 'Tit for Tat' },
  { value: 'strategy:grim_trigger', label: 'Grudger' },
  { value: 'strategy:always_cooperate', label: 'Always Cooperate' },
  { value: 'strategy:always_defect', label: 'Always Cheat' },
  { value: 'strategy:random', label: 'Coin Flip' },
];
const isStrategy = (seat: string) => seat.startsWith('strategy:');

const PACES = {
  quick: { label: 'quick', hint: '1 min to talk', a: 3000, c: 60000, x: 20000, r: 4000 },
  normal: { label: 'relaxed', hint: '3 min to talk', a: 8000, c: 180000, x: 30000, r: 5000 },
  test: { label: 'blitz', hint: '10 s to talk', a: 2000, c: 10000, x: 10000, r: 2000 },
} as const;
type Pace = keyof typeof PACES;

const PRESETS = [
  { value: 'static', label: 'fixed', hint: 'same every round' },
  { value: 'random_walk', label: 'noisy', hint: 'drift ±20%' },
  { value: 'adaptive_anti_coop', label: 'tempting', hint: 'cheating pays more when trust is high' },
  { value: 'escalating_stakes', label: 'escalating', hint: 'stakes grow every round' },
];

function Choice<T extends string>({ value, onChange, options }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: string; hint?: string }[];
}) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup">
      {options.map((o) => (
        <button type="button" role="radio" aria-checked={value === o.value} key={o.value} onClick={() => onChange(o.value)}
          className={clsx('hbtn flex-col items-start gap-0 px-4 py-2 text-left', value === o.value && 'bg-hi hover:bg-hi -rotate-1')}>
          <span className="text-[21px]">{o.label}</span>
          {o.hint && <span className="text-[15px] text-ink-3">{o.hint}</span>}
        </button>
      ))}
    </div>
  );
}

function Count({ value, onChange, min, max, label }: { value: number; onChange: (n: number) => void; min: number; max: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className="hbtn h-10 w-10 p-0" disabled={value <= min} onClick={() => onChange(value - 1)} aria-label={`Fewer ${label}`}>−</button>
      <span className="w-8 text-center text-[28px] tabular-nums" aria-live="polite">{value}</span>
      <button type="button" className="hbtn h-10 w-10 p-0" disabled={value >= max} onClick={() => onChange(value + 1)} aria-label={`More ${label}`}>+</button>
    </span>
  );
}

export default function CreateExperimentPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [seats, setSeats] = useState<string[]>(['human', 'claude-haiku-5-5', 'claude-haiku-5-5']);
  const [numRounds, setNumRounds] = useState(5);
  const [maxRefusals, setMaxRefusals] = useState(2);
  const [pace, setPace] = useState<Pace>('quick');
  const [preset, setPreset] = useState('static');

  const setPlayers = (n: number) =>
    setSeats((s) => (n > s.length ? [...s, ...Array(n - s.length).fill('claude-haiku-5-5')] : s.slice(0, n)));

  const humans = seats.filter((s) => s === 'human').length;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const p = PACES[pace];
    try {
      const config: ExperimentConfig = {
        numPlayers: seats.length,
        numRounds,
        maxRefusals,
        payoffOrdering: { order: ['T₂', 'R₃', 'T₁', 'S₂', 'P₀', 'S₁'] },
        payoffBounds: { min: 0, max: 100 },
        payoffGenerator: { type: 'preset', preset },
        players: seats.map((seat, i) =>
          seat === 'human'
            ? { slot: i, type: 'human' as PlayerType }
            : isStrategy(seat)
              ? { slot: i, type: 'scripted' as PlayerType, scriptedStrategy: seat.slice('strategy:'.length) as any }
              : { slot: i, type: 'ai' as PlayerType, aiModel: seat }
        ),
        announcementDuration: p.a,
        communicationDuration: p.c,
        actionDuration: p.x,
        revelationDuration: p.r,
      };
      const res = await apiService.createExperiment({ name: name.trim() || 'Untitled game', config });
      try { sessionStorage.setItem(`role:${res.experimentId}`, 'experimenter'); } catch {}
      navigate(`/lobby/${res.experimentId}?code=${res.lobbyCode}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-5 pb-16 pt-8">
      <h1 className="text-[44px] leading-none">set the table</h1>
      <p className="mt-2 text-ink-2">You host and watch. Anyone with the code can take a seat marked <b>person</b>. Claude plays its seats, and the wind-up players follow a fixed rule like Tit for Tat.</p>

      <form onSubmit={submit} className="mt-8 space-y-9">
        <section>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[28px]">who&rsquo;s playing?</h2>
            <Count value={seats.length} onChange={setPlayers} min={2} max={8} label="seats" />
          </div>
          <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-4">
            {seats.map((seat, i) => (
              <label key={i} className="flex flex-col items-center gap-1">
                <span className="bob" style={{ animationDelay: `${-i * 0.6}s` }}>
                  <Prisoner color={stripeOf(i)} ai={seat !== 'human' && !isStrategy(seat)} bot={isStrategy(seat)} size={50} />
                </span>
                <select className="wob-2 cursor-pointer bg-white px-2 py-1 text-[18px] outline-none" value={seat}
                  onChange={(e) => setSeats(seats.map((s, j) => (j === i ? e.target.value : s)))} aria-label={`Seat ${i + 1}`}>
                  {SEATS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  <optgroup label="fixed strategy">
                    {STRATEGIES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </optgroup>
                </select>
              </label>
            ))}
          </div>
          {humans === 0 && <p className="mt-4 text-center text-ink-3">No people seated, so you&rsquo;ll just watch.</p>}
        </section>

        <section className="grid gap-6 sm:grid-cols-2">
          <div><h2 className="mb-2 text-[24px]">rounds</h2><Count value={numRounds} onChange={setNumRounds} min={1} max={30} label="rounds" /></div>
          <div><h2 className="mb-2 text-[24px]">walk-aways each</h2><Count value={maxRefusals} onChange={setMaxRefusals} min={0} max={10} label="walk-aways" /></div>
        </section>

        <section>
          <h2 className="mb-2 text-[24px]">pace</h2>
          <Choice value={pace} onChange={setPace} options={(Object.keys(PACES) as Pace[]).map((k) => ({ value: k, label: PACES[k].label, hint: PACES[k].hint }))} />
        </section>

        <section>
          <h2 className="mb-2 text-[24px]">payoffs</h2>
          <Choice value={preset} onChange={setPreset} options={PRESETS} />
        </section>

        <section>
          <h2 className="mb-2 text-[24px]">name it <span className="text-ink-4">(optional)</span></h2>
          <input className="field" placeholder="friday night dilemma" value={name} onChange={(e) => setName(e.target.value)} aria-label="Game name" />
        </section>

        {error && <p className="text-[#e4572e]">{error}</p>}

        <div className="flex flex-col-reverse items-center gap-3 sm:flex-row sm:justify-end">
          <button type="button" className="text-ink-3 underline decoration-wavy underline-offset-4" onClick={() => navigate('/')} disabled={loading}>cancel</button>
          <button type="submit" className="hbtn-hi px-7 py-3 text-[26px]" disabled={loading}>{loading ? 'setting up…' : 'open the lobby →'}</button>
        </div>
      </form>
    </div>
  );
}
