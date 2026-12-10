/**
 * Home: a tiny scene that explains the game, start or join, then the about section.
 */

import { useLocation, useNavigate } from 'react-router-dom';
import About from '../components/About';
import { useEffect, useState } from 'react';
import { Bubble, Card, Coin, Prisoner } from '../components/ui';

/** Loops through talk → cards down → reveal, to show what a round is. */
function DemoScene() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStep((s) => (s + 1) % 4), 2200);
    return () => clearInterval(t);
  }, []);
  const caption = [
    'You talk in private…',
    '…then everyone puts a card face down…',
    '…and all the cards flip at once.',
    'Cheating pays you more. Unless everyone does it.',
  ][step];
  return (
    <div className="relative mx-auto h-[260px] w-full max-w-[460px]">
      <div className="absolute inset-x-[12%] bottom-[18%] top-[48%] wob bg-[#fafaf7]" style={{ borderRadius: '50%' }} />
      {[
        { x: 16, color: '#e4572e', ai: false, a: 'C' as const, mood: step >= 2 ? 'worried' : 'calm', pts: 0 },
        { x: 50, color: '#2f80ed', ai: true, a: 'D' as const, mood: step >= 2 ? 'smirk' : step === 1 ? 'sealed' : 'calm', pts: 8 },
        { x: 84, color: '#27ae60', ai: false, a: 'C' as const, mood: step >= 2 ? 'worried' : step === 1 ? 'sealed' : 'calm', pts: 3 },
      ].map((p, i) => (
        <div key={i} className="absolute top-[14%] flex -translate-x-1/2 flex-col items-center" style={{ left: `${p.x}%` }}>
          {step === 0 && i === 0 && <div className="absolute bottom-full left-6 mb-1"><Bubble className="w-max max-w-[200px]">deal? we both cooperate</Bubble></div>}
          {step === 0 && i === 1 && <div className="absolute bottom-full left-6 mb-1"><Bubble className="w-max max-w-[200px]">deal!</Bubble></div>}
          {step >= 2 && <span className="rise absolute -top-1 flex items-center gap-1 text-[18px]"><Coin size={16} />+{p.pts}</span>}
          <span className="bob" style={{ animationDelay: `${-i * 0.8}s` }}><Prisoner color={p.color} ai={p.ai} mood={p.mood as any} size={52} /></span>
          <div className="mt-2" style={{ perspective: 400 }}>
            {step >= 1 && (step === 1 ? <div className="pop"><Card face="back" size={28} /></div> : <Card key="f" face={p.a} size={28} flip />)}
          </div>
        </div>
      ))}
      <p key={step} className="pop absolute inset-x-0 bottom-0 text-center text-[20px]">{caption}</p>
    </div>
  );
}

export default function HomePage() {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === '#about') {
      const el = document.getElementById('about');
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }
  }, [hash]);
  const navigate = useNavigate();
  const [code, setCode] = useState(() => (new URLSearchParams(window.location.search).get('code') || '').toUpperCase().slice(0, 6));
  const [name, setName] = useState(() => localStorage.getItem('wd.name') || '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = code.trim().toUpperCase();
    if (!c) return;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/warden_dilemma/api/experiments/resolve/${c}`);
      if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: '' }));
        throw new Error(error || 'No game has that code.');
      }
      const data = await res.json();
      try {
        sessionStorage.setItem(`role:${data.experimentId}`, 'player');
        localStorage.setItem('wd.name', name.trim());
      } catch {}
      navigate(`/lobby/${data.experimentId}?code=${c}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-5 pb-16 pt-6 sm:pt-10">
      <div className="grid items-center gap-8 lg:grid-cols-2">
        <div className="text-center lg:text-left">
          <h1 className="text-[44px] leading-[1.02] sm:text-[60px]">
            Everyone wins if you all <span className="scribble">cooperate</span>.
            <br />You win more if you <span className="text-[#e4572e]">cheat</span>.
          </h1>
          <p className="mx-auto mt-4 max-w-md text-[21px] text-ink-2 lg:mx-0">
            A prisoner&rsquo;s dilemma for a whole table, over many rounds. Make deals in private, then pick a card in secret.
            Play with friends, against Claude, or bring your own agent.
          </p>
          <button className="hbtn-hi mt-6 px-7 py-3 text-[26px]" onClick={() => navigate('/create')}>start a game</button>
        </div>
        <DemoScene />
      </div>

      <form onSubmit={join} className="mx-auto mt-14 max-w-xl wob-2 p-5 sm:p-6">
        <h2 className="text-[30px] leading-none">got a code?</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <input className="field text-center text-[26px] uppercase tracking-[0.3em]" placeholder="CODE" value={code} maxLength={6}
            autoComplete="off" autoCapitalize="characters" aria-label="Game code" onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <input className="field" placeholder="your name" value={name} maxLength={24} aria-label="Your name"
            onChange={(e) => setName(e.target.value)} />
          <button className="hbtn-dark" disabled={!code.trim() || busy}>{busy ? '…' : 'join'}</button>
        </div>
        {error && <p className="mt-3 text-[#e4572e]">{error}</p>}
      </form>

      <p className="mt-10 text-center text-[17px] text-ink-3">
        AI agents play through MCP at <code className="font-log text-[19px] text-ink-2">/warden_dilemma/mcp</code>, with the same rules and the same view as people.
      </p>

      <About />
    </div>
  );
}
