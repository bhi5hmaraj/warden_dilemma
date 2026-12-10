/**
 * Lobby Page
 *
 * Waiting room where players join before game starts.
 * Shows player list and lobby code.
 */

import { useEffect, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';

import { colyseusService } from '../services/colyseus.service';
import { apiService } from '../services/api.service';
import { Bubble, ErrorCard, Loading, Prisoner, stripeOf } from '../components/ui';

type SeatConfig = { slot: number; type: string; aiModel?: string; scriptedStrategy?: string };

const STRATEGY_NAMES: Record<string, string> = {
  tit_for_tat: 'Tit for Tat', grim_trigger: 'Grudger', always_cooperate: 'Always Cooperate',
  always_defect: 'Always Cheat', random: 'Coin Flip',
};

/** The name the seat will have in the game (the server names seats the same way). */
function seatName(p: SeatConfig) {
  const m = p.aiModel?.match(/claude-(haiku|sonnet|opus)/);
  const base = p.type === 'scripted' ? STRATEGY_NAMES[p.scriptedStrategy ?? ''] ?? 'Strategy'
    : m ? `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)}` : 'AI';
  return `${base} ${p.slot + 1}`;
}

export default function LobbyPage() {
  const { experimentId } = useParams<{ experimentId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const inferredRole = (() => {
    const stored = experimentId ? sessionStorage.getItem(`role:${experimentId}`) : null;
    return (stored as 'experimenter' | 'player') || 'player';
  })();
  const lobbyCode = searchParams.get('code') || experimentId?.slice(-6).toUpperCase();

  const [connected, setConnected] = useState(false);
  const [waitingPlayers, setWaitingPlayers] = useState<any[]>([]);
  const [isReady, setIsReady] = useState(false);
  const [experimentName, setExperimentName] = useState('');
  const [experimenterConnected, setExperimenterConnected] = useState(false);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [requiredPlayers, setRequiredPlayers] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [seats, setSeats] = useState<SeatConfig[]>([]);

  useEffect(() => {
    if (!experimentId) return;
    apiService.getExperiment(experimentId)
      .then((d) => setSeats(d?.experiment?.config?.players ?? []))
      .catch(() => {});
  }, [experimentId]);

  useEffect(() => {
    joinLobby();

    return () => {
      colyseusService.leaveRoom();
    };
  }, []);

  const joinLobby = async () => {
    try {
      const room = await colyseusService.joinLobby(
        experimentId!,
        inferredRole,
        inferredRole === 'player' ? (localStorage.getItem('wd.name') || undefined) : undefined
      );

      setConnected(true);
      setRoomId(room.id);

      // Initialize local UI state from the current room state
      console.log('[Lobby] Initial state:', {
        waitingPlayers: room.state.waitingPlayers.length,
        isReady: room.state.isReady,
        experimentName: room.state.experimentName,
        requiredPlayers: (room.state as any).requiredPlayers,
        experimenterConnected: (room.state as any).experimenterConnected,
      });

      setWaitingPlayers([...room.state.waitingPlayers]);
      setIsReady(room.state.isReady);
      setExperimentName(room.state.experimentName);
      setRequiredPlayers((room.state as any).requiredPlayers || 0);
      setExperimenterConnected(!!(room.state as any).experimenterConnected);

      // Correctly subscribe to schema change events
      // Note: onChange is a METHOD, not an assignable property
      const offRootChange = room.state.onChange(() => {
        console.log('[Lobby] state.onChange', {
          waitingCount: room.state.waitingPlayers.length,
          waitingPlayers: [...room.state.waitingPlayers],
          isReady: room.state.isReady,
          experimentName: room.state.experimentName,
          experimenterConnected: (room.state as any).experimenterConnected,
        });
        setWaitingPlayers([...room.state.waitingPlayers]);
        setIsReady(room.state.isReady);
        setExperimentName(room.state.experimentName);
        setRequiredPlayers((room.state as any).requiredPlayers || 0);
        // new field from server
        // @ts-ignore
        setExperimenterConnected(!!room.state.experimenterConnected);
      });

      // Additionally, track fine-grained changes on the waitingPlayers array
      const offAdd = room.state.waitingPlayers.onAdd?.((player: any, index: number) => {
        console.log('[Lobby] waitingPlayers.onAdd', { index, player });
        setWaitingPlayers([...room.state.waitingPlayers]);
      });
      const offRemove = room.state.waitingPlayers.onRemove?.((player: any, index: number) => {
        console.log('[Lobby] waitingPlayers.onRemove', { index, player });
        setWaitingPlayers([...room.state.waitingPlayers]);
      });

      // Clean up listeners when leaving the page/room
      room.onLeave.once(() => {
        offRootChange && offRootChange();
        offAdd && offAdd();
        offRemove && offRemove();
      });

      // Listen for game start
      room.onMessage('game_started', (message) => {
        console.log('Game started, joining game room:', message.gameRoomId);
        navigate(`/game/${message.gameRoomId}?experimentId=${experimentId}`);
      });

      room.onMessage('lobby_ready', (message) => {
        console.log('Lobby ready:', message);
      });

      // Capture assigned player id and token (for game join)
      room.onMessage('player_assigned', (msg: { playerId: string; slot: number; token?: string; experimentId?: string }) => {
        console.log('[Lobby] player_assigned', msg);
        colyseusService.setPlayerId(msg.playerId, experimentId!);
        if (msg.token) { colyseusService.setJoinToken(experimentId!, msg.token); }
        try { sessionStorage.setItem(`role:${experimentId}`, 'player'); } catch {}
      });

      // Capture experimenter join token
      room.onMessage('experimenter_token', (msg: { token: string; experimentId?: string }) => {
        console.log('[Lobby] experimenter_token');
        if (msg.token) { colyseusService.setJoinToken(experimentId!, msg.token); }
        try { sessionStorage.setItem(`role:${experimentId}`, 'experimenter'); } catch {}
      });

      room.onError((code, message) => {
        setError(`Error ${code}: ${message}`);
      });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleStartGame = () => {
    colyseusService.requestGameStart();
  };

  const copyLink = async () => {
    const url = `${window.location.origin}/warden_dilemma/?code=${lobbyCode}`;
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {}
  };

  if (error) return <ErrorCard message={error} onHome={() => navigate('/')} />;
  if (!connected) return <Loading label="Opening the lobby" />;

  const host = inferredRole === 'experimenter';
  const open = Math.max(requiredPlayers - waitingPlayers.length, 0);
  // People take the human seats in order; Claude and the strategies are seated from the start.
  const humanSlots = seats.filter((p) => p.type === 'human').map((p) => p.slot);
  const machines = seats.filter((p) => p.type === 'ai' || p.type === 'scripted');

  return (
    <div className="mx-auto max-w-3xl px-5 pb-16 pt-8 text-center">
      <p className="text-ink-3">{host ? 'you are hosting' : 'you have a seat at'}</p>
      <h1 className="text-[40px] leading-none">{experimentName || 'the waiting room'}</h1>

      <div className="mx-auto mt-6 inline-block wob-2 px-8 py-4">
        <p className="text-ink-3">the code</p>
        <p className="text-[52px] leading-none tracking-[0.25em]">{lobbyCode}</p>
        {host && (
          <button className="mt-2 text-[17px] text-ink-2 underline decoration-wavy underline-offset-4" onClick={copyLink}>
            {copied ? 'copied!' : 'copy an invite link'}
          </button>
        )}
      </div>

      <div className="mt-10 flex flex-wrap items-end justify-center gap-x-8 gap-y-6">
        {waitingPlayers.map((p, i) => (
          <div key={p.sessionId} className="pop relative flex flex-col items-center">
            {i === waitingPlayers.length - 1 && <div className="absolute bottom-full mb-1"><Bubble className="w-max max-w-[200px]">hi!</Bubble></div>}
            <span className="bob" style={{ animationDelay: `${-i * 0.7}s` }}><Prisoner color={stripeOf(humanSlots[i] ?? i)} size={54} /></span>
            <span className="text-[19px]">{p.name}</span>
          </div>
        ))}
        {machines.map((p) => (
          <div key={`seat-${p.slot}`} className="flex flex-col items-center">
            <Prisoner color={stripeOf(p.slot)} ai={p.type === 'ai'} bot={p.type === 'scripted'} size={54} />
            <span className="text-[19px]">{seatName(p)}</span>
          </div>
        ))}
        {Array.from({ length: open }, (_, i) => (
          <div key={`open-${i}`} className="flex flex-col items-center opacity-30">
            <Prisoner color="#bdbdbd" mood="sealed" size={54} />
            <span className="text-[19px]">empty seat</span>
          </div>
        ))}
      </div>
      {requiredPlayers === 0 && <p className="mt-4 text-ink-3">No seats for people here: Claude plays every seat.</p>}

      {host ? (
        <div className="mt-10">
          <button className="hbtn-hi px-8 py-3 text-[26px]" onClick={handleStartGame} disabled={!isReady}>
            {isReady ? 'start the game →' : `waiting for ${open} more…`}
          </button>
          <p className="mt-3 text-[16px] text-ink-3">As host you hear every private message and see every card.</p>
        </div>
      ) : (
        <p className="mt-10 text-[20px] text-ink-2">
          The host starts when everyone&rsquo;s here<span className="dot1">.</span><span className="dot2">.</span><span className="dot3">.</span>
        </p>
      )}
      <p className={experimenterConnected ? 'sr-only' : 'mt-4 text-[16px] text-[#e4572e]'}>{experimenterConnected ? 'host connected' : 'the host isn’t here yet'}</p>
      <span className="sr-only">Room {roomId}</span>
    </div>
  );
}
