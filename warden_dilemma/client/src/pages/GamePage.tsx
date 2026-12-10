/**
 * The game: players stand around a table. Talk in speech bubbles, put a card
 * face down, and every card flips at the reveal. The host watches everything.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { HourglassMedium, PaperPlaneRight, Eye } from '@phosphor-icons/react';
import { colyseusService } from '../services/colyseus.service';
import { GamePhase, PayoffMatrix, PlayerAction, PlayerState } from '../types';
import { ACTION_WORD, Bubble, Card, Coin, Loading, Mood, PayoffMachine, Pip, Prisoner, stripeOf } from '../components/ui';

type Msg = { id: string; from: string; to: string; content: string; timestamp: number; round: number };
type Round = { round: number; actions: Record<string, string>; payoffs: Record<string, number> };

const TRAIL: { key: GamePhase; word: string }[] = [
  { key: 'announcement', word: 'terms' },
  { key: 'communication', word: 'talk' },
  { key: 'action', word: 'choose' },
  { key: 'revelation', word: 'reveal' },
];

export default function GamePage() {
  const { roomId } = useParams<{ roomId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const experimentId = searchParams.get('experimentId') || undefined;
  const role: 'experimenter' | 'player' =
    experimentId ? ((sessionStorage.getItem(`role:${experimentId}`) as any) || 'player') : 'player';
  const host = role === 'experimenter';

  const [connected, setConnected] = useState(false);
  const [phase, setPhase] = useState<GamePhase>('waiting');
  const [round, setRound] = useState(0);
  const [totalRounds, setTotalRounds] = useState(0);
  const [phaseEndsAt, setPhaseEndsAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [matrix, setMatrix] = useState<PayoffMatrix | null>(null);
  const [players, setPlayers] = useState<PlayerState[]>([]);
  const [me, setMe] = useState<string>(() => (experimentId && sessionStorage.getItem(`playerId:${experimentId}`)) || '');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [rounds, setRounds] = useState<Round[]>([]);
  const [choice, setChoice] = useState<PlayerAction | null>(null);
  const [sealed, setSealed] = useState(false);
  const [peer, setPeer] = useState('');
  const [seen, setSeen] = useState<Record<string, number>>({});
  const [showTerms, setShowTerms] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    join();
    return () => colyseusService.leaveRoom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const join = async () => {
    try {
      const remembered = colyseusService.getPlayerId(experimentId);
      const room = await colyseusService.joinGame(roomId!, role, host ? undefined : remembered);
      setConnected(true);

      const syncPlayers = () => {
        const list = Array.from((room.state.players as any).values()) as any[];
        setPlayers(list.map((p) => ({
          id: p.id, slot: p.slot, type: p.type, name: p.name, isConnected: p.isConnected,
          cumulativeScore: p.cumulativeScore, refusalsRemaining: p.refusalsRemaining,
          currentAction: p.currentAction, actionSubmitted: p.actionSubmitted,
        })));
      };
      (room.state.players as any).onAdd((player: any) => {
        player.onChange?.(syncPlayers);
        syncPlayers();
      }, true);
      (room.state.players as any).onRemove?.(syncPlayers);

      (room.state.chatHistory as any).onAdd((m: any) => {
        setMessages((prev) => prev.some((x) => x.id === m.id) ? prev : [...prev, {
          id: m.id, from: m.fromPlayer, to: m.toPlayer, content: m.content, timestamp: m.timestamp, round: m.roundNumber,
        }]);
      }, true);

      (room.state.roundHistory as any).onAdd((r: any) => {
        const parse = (s: string) => { try { return JSON.parse(s); } catch { return {}; } };
        setRounds((prev) => prev.some((x) => x.round === r.roundNumber) ? prev : [...prev, {
          round: r.roundNumber, actions: parse(r.actions), payoffs: parse(r.payoffs),
        }]);
      }, true);

      room.state.listen('phase', (v: GamePhase) => setPhase(v), true);
      room.state.listen('currentRound', (v: number) => setRound(v), true);
      room.state.listen('totalRounds', (v: number) => setTotalRounds(v), true);
      room.state.listen('phaseEndsAt', (v: number) => setPhaseEndsAt(v), true);
      room.state.listen('currentPayoffMatrix', (v: string) => { if (v) { try { setMatrix(JSON.parse(v)); } catch {} } }, true);

      room.onMessage('player_connected', (m: any) => m?.playerId && setMe(m.playerId));
      room.onMessage('phase_start', (m: any) => {
        if (m.phase === 'action') { setSealed(false); setChoice(null); }
      });
      room.onMessage('action_confirmed', () => setSealed(true));
      room.onMessage('game_ended', () => setPhase('ended'));
      room.onMessage('error', (m: any) => setToast(m?.message || 'Something went wrong'));
      room.onMessage('*', () => {});
      room.onError((code, message) => setToast(`Error ${code}: ${message}`));

      if (host) setTimeout(() => colyseusService.sendExperimenterStart(), 800);
    } catch (err) {
      setToast((err as Error).message);
      setTimeout(() => navigate('/'), 2500);
    }
  };

  const byId = useMemo(() => Object.fromEntries(players.map((p) => [p.id, p])), [players]);
  const meP = byId[me] as PlayerState | undefined;
  const others = players.filter((p) => p.id !== me).sort((a, b) => a.slot - b.slot);
  const active = peer || others[0]?.id || '';
  const secondsLeft = phaseEndsAt ? Math.max(0, Math.ceil((phaseEndsAt - now) / 1000)) : 0;
  const lastRound = rounds.find((r) => r.round === round);
  const incoming = (id: string) => messages.filter((m) => m.from === id && m.to === me).length;
  const unread = (id: string) => (id === active && phase === 'communication' ? 0 : incoming(id) - (seen[id] ?? 0));

  useEffect(() => {
    if (active && phase === 'communication') setSeen((s) => ({ ...s, [active]: incoming(active) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, phase, messages.length]);

  if (!connected) return <Loading label="Taking your seat" />;

  const highlight = phase === 'revelation' && lastRound && me && lastRound.actions[me]
    ? { action: lastRound.actions[me], others: Object.entries(lastRound.actions).filter(([id, a]) => id !== me && a === 'C').length }
    : undefined;

  const prompt = (() => {
    if (phase === 'waiting') return 'Waiting for the game to start';
    if (phase === 'ended') return 'That was the last round.';
    if (host) {
      return {
        announcement: 'Everyone is reading the payoffs.',
        communication: 'They are talking in private. You hear everything.',
        action: 'Cards going down. Only you can see them.',
        revelation: 'Cards up!',
      }[phase as string] ?? '';
    }
    return {
      announcement: 'Here is what this round pays.',
      communication: 'Talk to anyone, in private.',
      action: sealed ? 'Your card is down. Waiting for the others.' : 'Pick your card. Nobody sees it until everyone has picked.',
      revelation: 'Cards up!',
    }[phase as string] ?? '';
  })();

  return (
    <div className="mx-auto max-w-6xl px-3 pb-16 pt-4 sm:px-6">
      {/* Round, phase trail, timer */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[19px]">
        <div>round <b className="text-[24px]">{round || '–'}</b> <span className="text-ink-3">of {totalRounds || '–'}</span></div>
        <ol className="order-3 flex w-full items-center justify-center gap-1.5 text-[18px] sm:order-none sm:w-auto">
          {TRAIL.map((t, i) => (
            <li key={t.key} className="flex items-center gap-1.5">
              {i > 0 && <span className="text-ink-4">→</span>}
              <span className={clsx(t.key === phase ? 'scribble px-0.5 text-ink' : 'text-ink-4')}>{t.word}</span>
            </li>
          ))}
        </ol>
        <div className={clsx('flex items-center gap-1 text-[24px]', secondsLeft > 0 && secondsLeft <= 5 && 'wiggle text-[#e4572e]')}>
          <HourglassMedium size={22} weight="bold" />
          <span className="tabular-nums">{phase === 'ended' || phase === 'waiting' ? '–' : fmt(secondsLeft)}</span>
        </div>
      </div>

      <h1 key={`${phase}-${round}-${sealed}`} className="pop mt-3 text-center text-[26px] leading-tight sm:text-[32px]">{prompt}</h1>
      {host && <p className="mt-1 flex items-center justify-center gap-1 text-[16px] text-ink-3"><Eye size={16} weight="bold" /> you are the host</p>}

      <div className="mt-2 grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0">
          <TableScene
            players={players} me={me} host={host} phase={phase} round={round} messages={messages}
            lastRound={lastRound} active={active} unread={unread} secondsLeft={secondsLeft} rounds={rounds}
            onPick={(id) => { if (!host && id !== me) setPeer(id); }}
          />

          {/* Phase panel */}
          <div className="mx-auto mt-2 max-w-2xl">
            {phase === 'ended' && <Ended players={players} me={me} onRecord={() => experimentId && navigate(`/results/${experimentId}`)} />}

            {!host && phase === 'communication' && (
              <Chat me={me} peer={active} others={others} messages={messages} round={round} byId={byId} rounds={rounds}
                onPeer={setPeer} unread={unread} />
            )}

            {!host && phase === 'action' && matrix && !sealed && (
              <div>
                <div className="grid gap-3 sm:grid-cols-3">
                  {(['C', 'D', 'OPT_OUT'] as PlayerAction[]).map((a) => {
                    const out = a === 'OPT_OUT' && (!meP || meP.refusalsRemaining <= 0);
                    const range = a === 'C' ? matrix.cooperate : a === 'D' ? matrix.defect : [matrix.optOut];
                    return (
                      <button key={a} disabled={out} onClick={() => setChoice(a)} aria-pressed={choice === a}
                        className={clsx('hbtn flex-col gap-1 py-4 sm:py-5', choice === a && (a === 'D' ? 'bg-steel text-white hover:bg-steel' : 'bg-hi hover:bg-hi'), choice === a && '-rotate-1 scale-[1.03]')}>
                        <span className="text-[26px]">{ACTION_WORD[a]}</span>
                        <span className={clsx('text-[16px]', choice === a && a === 'D' ? 'text-white/70' : 'text-ink-3')}>
                          {a === 'OPT_OUT' ? `+${matrix.optOut} · ${meP?.refusalsRemaining ?? 0} left` : `+${Math.min(...range)} to +${Math.max(...range)}`}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <button className="hbtn-dark mt-4 w-full py-3 text-[24px]" disabled={!choice} onClick={() => choice && colyseusService.submitAction(choice)}>
                  {choice ? `put "${ACTION_WORD[choice]}" face down` : 'pick a card first'}
                </button>
              </div>
            )}

            {host && phase !== 'waiting' && phase !== 'ended' && <HostLog messages={messages} byId={byId} />}

            {/* Phones: payoffs under the table (the sidebar has them on wide screens) */}
            {matrix && (phase === 'announcement' || phase === 'revelation' || showTerms) && phase !== 'ended' && (
              <div className="pop mt-5 wob-2 p-4 lg:hidden">
                <PayoffMachine matrix={matrix} compact highlight={highlight} />
              </div>
            )}
            {matrix && (phase === 'communication' || phase === 'action') && (
              <button className="mx-auto mt-4 block text-[17px] lg:hidden text-ink-3 underline decoration-wavy decoration-ink-4 underline-offset-4 hover:text-ink"
                onClick={() => setShowTerms((v) => !v)}>
                {showTerms ? 'hide the payoffs' : 'show the payoffs'}
              </button>
            )}
          </div>
        </div>

        <aside className="space-y-6 lg:sticky lg:top-4 lg:self-start">
          {matrix && phase !== 'ended' && phase !== 'waiting' && (
            <section className="hidden lg:block">
              <h2 className="mb-1 text-[24px]">{host ? 'what each player gets' : 'what you get'}</h2>
              <div className="wob-2 p-3"><PayoffMachine matrix={matrix} compact highlight={highlight} /></div>
            </section>
          )}
          <Standings players={players} me={me} host={host} rounds={rounds} />
        </aside>
      </div>

      {toast && (
        <div role="status" className="pop fixed inset-x-4 bottom-4 z-50 mx-auto max-w-sm wob bg-hi px-4 py-2 text-center">{toast}</div>
      )}
    </div>
  );
}

function fmt(s: number) {
  const m = Math.floor(s / 60);
  return m ? `${m}:${String(s % 60).padStart(2, '0')}` : `${s}`;
}

/** Everyone around an oval table, with their card in front of them. */
function TableScene({ players, me, host, phase, round, messages, lastRound, active, unread, secondsLeft, onPick, rounds }: {
  players: PlayerState[]; me: string; host: boolean; phase: GamePhase; round: number; messages: Msg[];
  lastRound?: Round; active: string; unread: (id: string) => number; secondsLeft: number; onPick: (id: string) => void;
  rounds: Round[];
}) {
  // During the reveal the round just played is already on the table as a card.
  const past = rounds.filter((r) => !(phase === 'revelation' && r.round === round));
  const sorted = [...players].sort((a, b) => a.slot - b.slot);
  const start = Math.max(0, sorted.findIndex((p) => p.id === me));
  const seats = [...sorted.slice(start), ...sorted.slice(0, start)];
  const n = Math.max(seats.length, 1);
  const revealed = phase === 'revelation' && lastRound;
  const down = players.filter((p) => p.actionSubmitted).length;

  const bubbleFor = (p: PlayerState): { text: string; to?: string } | undefined => {
    const mine = messages.filter((m) => m.round === round && m.from === p.id && (host || p.id === me || m.to === me));
    const m = mine[mine.length - 1];
    if (!m) return undefined;
    const to = players.find((x) => x.id === m.to)?.name;
    return { text: m.content.length > 80 ? `${m.content.slice(0, 78)}…` : m.content, to: host || p.id === me ? to : undefined };
  };

  const moodOf = (p: PlayerState): Mood => {
    if (revealed) {
      const a = lastRound!.actions[p.id];
      const others = Object.entries(lastRound!.actions).filter(([id, x]) => id !== p.id && x === 'C').length;
      if (a === 'C') return others < (players.length - 1) / 2 ? 'worried' : 'happy';
      if (a === 'D') return 'smirk';
      return 'calm';
    }
    if (phase === 'action') {
      if (p.actionSubmitted) return 'sealed';
      return secondsLeft > 0 && secondsLeft <= 5 ? 'worried' : 'think';
    }
    if (phase === 'ended') return 'happy';
    return 'calm';
  };

  return (
    <div className="relative mx-auto mt-2 h-[330px] w-full max-w-3xl select-none sm:h-[460px]">
      {/* the table */}
      <div className="wob absolute left-[18%] right-[18%] top-[30%] bottom-[22%] rounded-[50%] bg-[#fafaf7]" style={{ borderRadius: '50%' }} />
      <div className="absolute left-1/2 top-[52%] -translate-x-1/2 -translate-y-1/2 text-center text-[16px] text-ink-3 sm:text-[18px]">
        {phase === 'action' && <span>{down} of {players.length} cards down</span>}
        {revealed && (
          <span>
            {Object.values(lastRound!.actions).filter((a) => a === 'C').length} cooperated ·{' '}
            {Object.values(lastRound!.actions).filter((a) => a === 'D').length} cheated
          </span>
        )}
        {phase === 'communication' && !host && <span className="hidden sm:inline">tap someone to talk</span>}
      </div>

      {seats.map((p, i) => {
        const ang = Math.PI / 2 + (i * 2 * Math.PI) / n;
        const x = 50 + 40 * Math.cos(ang);
        const y = 50 + 36 * Math.sin(ang);
        const cx = 50 + 20 * Math.cos(ang);
        const cy = 50 + 9 * Math.sin(ang);
        const isMe = p.id === me;
        const picked = !host && !isMe && p.id === active && phase === 'communication';
        const b = phase === 'communication' ? bubbleFor(p) : undefined; // cards take the table once players choose
        const a = revealed ? lastRound!.actions[p.id] : host ? p.currentAction : undefined;
        const showCard = phase === 'action' ? p.actionSubmitted : revealed;
        const pts = revealed ? lastRound!.payoffs[p.id] : undefined;
        const u = !host && !isMe ? unread(p.id) : 0;
        return (
          <div key={p.id}>
            {/* card in front of the player */}
            {showCard && (
              <div className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${cx}%`, top: `${cy}%`, perspective: 500 }}>
                {revealed || (host && a)
                  ? <Card key={`${round}-face`} face={(a as any) || 'back'} size={30} flip={!!revealed} />
                  : <div className="pop"><Card face="back" size={30} /></div>}
              </div>
            )}
            {/* the player */}
            <button
              type="button"
              onClick={() => onPick(p.id)}
              disabled={host || isMe}
              className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center disabled:cursor-default"
              style={{ left: `${x}%`, top: `${y}%` }}
              aria-label={isMe ? `You, ${p.cumulativeScore} points` : `${p.name}, ${p.cumulativeScore} points${u ? `, ${u} unread` : ''}`}
            >
              {b && (
                <div className="absolute bottom-full left-1/2 mb-1 hidden -translate-x-[30%] sm:block">
                  <Bubble tone={isMe ? 'hi' : 'white'} className="w-max max-w-[170px] text-left">
                    {b.to && <span className="block text-[13px] text-ink-3">to {b.to}</span>}
                    {b.text}
                  </Bubble>
                </div>
              )}
              {pts !== undefined && (
                <span className="rise absolute -top-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 text-[20px]">
                  <Coin size={18} />+{pts}
                </span>
              )}
              <span className={clsx('relative', phase !== 'action' && 'bob')} style={{ animationDelay: `${-i * 0.7}s` }}>
                {picked && <span className="absolute -bottom-1 left-1/2 h-3 w-[110%] -translate-x-1/2 rounded-[50%] bg-hi" />}
                <span className="relative block sm:hidden"><Prisoner color={stripeOf(p.slot)} ai={p.type !== 'human' && p.type !== 'scripted'} bot={p.type === 'scripted'} mood={moodOf(p)} size={40} /></span>
                <span className="relative hidden sm:block"><Prisoner color={stripeOf(p.slot)} ai={p.type !== 'human' && p.type !== 'scripted'} bot={p.type === 'scripted'} mood={moodOf(p)} size={56} /></span>
                {u > 0 && <span className="pop absolute -right-1 top-0 grid h-5 min-w-5 place-items-center rounded-full border-2 border-white bg-[#e4572e] px-1 text-[13px] leading-none text-white">{u}</span>}
                {!p.isConnected && p.type === 'human' && <span className="absolute -left-3 top-0 text-[14px] text-ink-3">zzz</span>}
              </span>
              <span className={clsx('mt-0.5 whitespace-nowrap text-[15px] leading-none sm:text-[17px]', isMe && 'scribble')}>
                {isMe ? 'you' : p.name}
              </span>
              <span className="text-[14px] leading-tight text-ink-3 sm:text-[15px]">{p.cumulativeScore} pts</span>
              {past.length > 0 && <History rounds={past} id={p.id} max={6} size={9} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function Chat({ me, peer, others, messages, round, byId, onPeer, unread, rounds }: {
  me: string; peer: string; others: PlayerState[]; messages: Msg[]; round: number;
  byId: Record<string, PlayerState>; onPeer: (id: string) => void; unread: (id: string) => number; rounds: Round[];
}) {
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const thread = messages.filter((m) => (m.from === me && m.to === peer) || (m.from === peer && m.to === me));
  useEffect(() => { const el = endRef.current; if (el) el.scrollTop = el.scrollHeight; }, [peer, thread.length]);
  const p = byId[peer];

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!peer || !text.trim()) return;
    colyseusService.sendChat(peer, text.trim());
    setText('');
  };

  return (
    <div className="wob-2 p-3 sm:p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-ink-3">talking to</span>
        {others.map((o) => (
          <button key={o.id} onClick={() => onPeer(o.id)}
            className={clsx('relative rounded-full px-3 py-0.5 text-[18px] transition', o.id === peer ? 'bg-hi' : 'text-ink-2 hover:bg-hi-soft')}>
            {o.name}
            {unread(o.id) > 0 && <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full border-2 border-white bg-[#e4572e]" />}
          </button>
        ))}
      </div>
      {p && rounds.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b-2 border-dotted border-ink-4/60 pb-2 text-[16px] text-ink-2">
          <span>{p.name} has played</span>
          <History rounds={rounds} id={p.id} size={13} />
          <span className="text-ink-3">{coopLine(rounds, p.id)}</span>
        </div>
      )}
      <div ref={endRef} className="max-h-[40vh] min-h-[120px] space-y-2 overflow-y-auto py-2" aria-live="polite">
        {thread.length === 0 && <p className="py-6 text-center text-ink-4">only {p?.name ?? 'they'} will see what you say here</p>}
        {thread.map((m, i) => {
          const mine = m.from === me;
          return (
            <div key={m.id}>
              {(i === 0 || thread[i - 1].round !== m.round) && <p className="my-1 text-center text-[15px] text-ink-4">round {m.round}</p>}
              <div className={clsx('flex', mine ? 'justify-end' : 'justify-start')}>
                <Bubble tail="none" tone={mine ? 'hi' : 'white'} className={clsx('max-w-[82%] text-[18px]', m.round !== round && 'opacity-50')}>{m.content}</Bubble>
              </div>
            </div>
          );
        })}
      </div>
      <form onSubmit={send} className="mt-2 flex gap-2">
        <input className="field flex-1" value={text} onChange={(e) => setText(e.target.value)} maxLength={500}
          placeholder={p ? `say something to ${p.name}…` : 'nobody to talk to'} disabled={!peer} aria-label="Message" />
        <button className="hbtn-hi px-4" disabled={!peer || !text.trim()} aria-label="Send"><PaperPlaneRight size={22} weight="fill" /></button>
      </form>
    </div>
  );
}

function HostLog({ messages, byId }: { messages: Msg[]; byId: Record<string, PlayerState> }) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = endRef.current; if (el) el.scrollTop = el.scrollHeight; }, [messages.length]);
  return (
    <div ref={endRef} className="mt-2 max-h-[300px] overflow-y-auto rounded-lg border-2 border-dashed border-ink-4 bg-[#f7f7f3] px-3 py-2 font-log text-[19px] leading-[1.15] text-ink-2">
      <div className="text-ink-3">&gt; tail -f private_messages</div>
      {messages.length === 0 && <div className="text-ink-4">(nobody has said anything yet)</div>}
      {messages.map((m) => (
        <div key={m.id}>
          <span className="text-ink-4">r{m.round}</span> <span style={{ color: stripeOf(byId[m.from]?.slot ?? 0) }}>{byId[m.from]?.name ?? m.from}</span>
          <span className="text-ink-4"> → </span>{byId[m.to]?.name ?? m.to}: {m.content}
        </div>
      ))}
    </div>
  );
}

/** A player's cards so far, oldest first (the last `max` when given). */
function History({ rounds, id, max, size = 12 }: { rounds: Round[]; id: string; max?: number; size?: number }) {
  const shown = max && rounds.length > max ? rounds.slice(-max) : rounds;
  return (
    <span className="mt-0.5 inline-flex items-center gap-[2px]">
      {max && rounds.length > max && <span className="mr-0.5 text-[11px] leading-none text-ink-4">…</span>}
      {shown.map((r) => (
        <Pip key={r.round} face={r.actions[id]} size={size} title={`round ${r.round}: ${ACTION_WORD[r.actions[id]] ?? 'nothing'}`} />
      ))}
    </span>
  );
}

function coopLine(rounds: Round[], id: string): string {
  const played = rounds.map((r) => r.actions[id]).filter((a) => a === 'C' || a === 'D');
  if (!played.length) return '';
  const c = played.filter((a) => a === 'C').length;
  return `cooperated ${c} of ${played.length}`;
}

function Standings({ players, me, host, rounds }: { players: PlayerState[]; me: string; host: boolean; rounds: Round[] }) {
  const sorted = [...players].sort((a, b) => b.cumulativeScore - a.cumulativeScore || a.slot - b.slot);
  const top = sorted[0]?.cumulativeScore ?? 0;
  const pct = (id: string) => {
    const played = rounds.map((r) => r.actions[id]).filter((a) => a === 'C' || a === 'D');
    return played.length ? Math.round((played.filter((a) => a === 'C').length / played.length) * 100) : null;
  };
  return (
    <section>
      <h2 className="mb-1 text-[24px]">scores {rounds.length > 0 && <span className="text-[16px] text-ink-3">&amp; past cards</span>}</h2>
      <ol>
        {sorted.map((p) => {
          const c = pct(p.id);
          return (
            <li key={p.id} className="border-b-2 border-dotted border-ink-4/60 py-1.5">
              <div className="flex items-center gap-2">
                <span className="h-3 w-3 rounded-sm border-2 border-ink" style={{ background: stripeOf(p.slot) }} />
                <span className={clsx('flex-1 truncate', p.id === me && !host && 'scribble')}>{p.id === me && !host ? 'you' : p.name}</span>
                {top > 0 && p.cumulativeScore === top && <span title="in the lead" className="text-[18px]">★</span>}
                <span className="tabular-nums text-[21px]">{p.cumulativeScore}</span>
              </div>
              {rounds.length > 0 && (
                <div className="flex items-center gap-2 pl-5">
                  <span className="flex flex-wrap gap-[2px]"><History rounds={rounds} id={p.id} size={11} /></span>
                  {c !== null && <span className="ml-auto text-[14px] text-ink-3">{c}% cooperate</span>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Ended({ players, me, onRecord }: { players: PlayerState[]; me: string; onRecord: () => void }) {
  const sorted = [...players].sort((a, b) => b.cumulativeScore - a.cumulativeScore);
  const top = sorted[0]?.cumulativeScore ?? 0;
  const winners = sorted.filter((p) => p.cumulativeScore === top);
  const iWon = winners.some((w) => w.id === me);
  return (
    <div className="pop text-center">
      <p className="text-[30px] leading-tight">
        {iWon ? <>You came out <span className="scribble">ahead</span>.</> : <><span className="scribble">{winners.map((w) => w.name).join(' & ')}</span> {winners.length > 1 ? 'tie' : 'wins'}.</>}
      </p>
      <p className="mt-1 text-ink-3">{sorted.map((p) => `${p.id === me ? 'you' : p.name} ${p.cumulativeScore}`).join(' · ')}</p>
      <button className="hbtn-hi mt-4" onClick={onRecord}>see who did what →</button>
    </div>
  );
}
