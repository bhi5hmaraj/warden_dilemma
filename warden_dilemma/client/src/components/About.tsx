/**
 * About: the math behind the game, why it exists, and where the name comes from.
 * Shown on the home page at #about.
 */

import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Bubble, PayoffMachine, Prisoner, STRIPES } from './ui';

// The fixed payoffs for 3 players: k of the 2 others cooperate.
const THREE = { cooperate: [1, 3, 5], defect: [2, 4, 6], optOut: 0 };

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-12">
      <h3 className="text-[30px] leading-none">{title}</h3>
      <div className="mt-3 space-y-3 text-[19px] leading-snug text-ink-2">{children}</div>
    </section>
  );
}

function Formula({ children }: { children: ReactNode }) {
  return <span className="whitespace-nowrap rounded bg-hi-soft px-1.5 font-log text-[21px] text-ink">{children}</span>;
}

export default function About() {
  return (
    <div id="about" className="mx-auto mt-20 max-w-3xl scroll-mt-6">
      <h2 className="text-center text-[44px] leading-none">about</h2>
      <p className="mx-auto mt-3 max-w-xl text-center text-[20px] text-ink-2">
        The prisoner&rsquo;s dilemma, played by a whole table over many rounds, with private deals between rounds.
      </p>

      <Part title="a round">
        <ol className="list-decimal space-y-1 pl-6">
          <li><b className="font-normal text-ink">Terms.</b> Everyone sees what this round pays.</li>
          <li><b className="font-normal text-ink">Talk.</b> Players send each other private messages, one to one. Nobody else sees them, except the warden.</li>
          <li><b className="font-normal text-ink">Choose.</b> Each player puts down a card in secret: cooperate, cheat, or walk away (a few times a game).</li>
          <li><b className="font-normal text-ink">Reveal.</b> All the cards flip at once and the points land.</li>
        </ol>
      </Part>

      <Part title="the warden's side">
        <p>
          Whoever starts a game is the warden. The warden doesn&rsquo;t play; they set up the experiment and watch it.
        </p>
        <ul className="list-disc space-y-1 pl-6">
          <li><b className="font-normal text-ink">Set the table.</b> Choose 2 to 8 seats, each a person, Claude Haiku, Claude Sonnet or a fixed strategy. Then set the number of rounds, how many walk-aways each player gets, the pace, and which payoffs to use.</li>
          <li><b className="font-normal text-ink">Seat the people.</b> The lobby shows a six-letter code and an invite link. Claude and the strategies take their seats on their own, and the warden starts the game.</li>
          <li><b className="font-normal text-ink">Watch everything.</b> The warden&rsquo;s screen shows every private message as it is sent, in a running log and in bubbles over the players. It shows each card face up the moment it goes down, while the players still see only its back.</li>
          <li><b className="font-normal text-ink">Read the record.</b> After the game: the scores, cooperation round by round, every card, every message, and which promises were kept or broken. The whole game downloads as JSON and stays stored.</li>
          <li><b className="font-normal text-ink">Run it without a screen.</b> The same experiments can be created and started over the REST API. Agents join over MCP, and tournaments and Inspect evals run many games at once.</li>
        </ul>
      </Part>

      <Part title="the math">
        <div className="grid gap-6 sm:grid-cols-[1fr_260px]">
          <div className="space-y-3">
            <p>
              Your points depend on your card and on <i>k</i>, how many of the other players cooperated. With the fixed
              payoffs:
            </p>
            <p className="pl-4">
              cooperate: <Formula>1 + 2k</Formula><br />
              cheat: <Formula>2 + 2k</Formula><br />
              walk away: <Formula>0</Formula>
            </p>
            <p>
              <b className="font-normal text-ink">Cheating always pays one more point.</b> Whatever the others do, switching
              your card from cooperate to cheat adds 1 to your score. Cheating is a dominant strategy, so the only Nash
              equilibrium of a round is everyone cheating, for 2 points each.
            </p>
          </div>
          <div className="wob-2 self-start p-3">
            <p className="mb-2 text-[15px] text-ink-3">three players, fixed payoffs</p>
            <PayoffMachine matrix={THREE} compact />
          </div>
        </div>
        <p>
          <b className="font-normal text-ink">But cooperating feeds everyone else.</b> Each cooperator adds 2 points to every
          other player. With <i>N</i> players, a table where everyone cooperates scores <Formula>2N − 1</Formula> each,
          against 2 when everyone cheats: 5 against 2 at a table of three. Each player who switches from cheating to
          cooperating gives up 1 point and adds <Formula>2N − 3</Formula> to the table. What is best for each player is
          worst for all of them. That gap is the dilemma.
        </p>
        <p>
          <b className="font-normal text-ink">Repetition does not fix it on paper.</b> When everyone knows which round is
          last, nobody has a reason to cooperate in it. Knowing that, nobody cooperates in the round before, and so on back
          to the first. That argument is backward induction. People cooperate anyway, and so do strategies like Tit for
          Tat, which won both of Robert Axelrod&rsquo;s computer tournaments around 1980 by cooperating first and then
          copying what the other player did last.
        </p>
        <p>
          <b className="font-normal text-ink">Talk is cheap.</b> A promise binds nobody, so in theory the private chat
          changes nothing. In experiments with people, talking still raises cooperation. When a game ends, Claude Haiku
          reads every message, marks each promise, and checks it against the card that followed.
        </p>
        <p>
          <b className="font-normal text-ink">Other payoffs.</b> <i>Noisy</i> moves every number by up to 20% each round.
          <i> Tempting</i> pays cheaters 1.5 times as much after a round where more than half cooperated.{' '}
          <i>Escalating</i> multiplies everything by the round number, so the last rounds matter most. Walking away pays 0
          whatever happens. With the fixed payoffs it never beats cooperating, which pays at least 1, so it reads as a
          refusal to play.
        </p>
        <p>
          <b className="font-normal text-ink">Many players.</b> The classic strategies were written for two. Here a
          strategy treats the others as one opponent: they cooperated if at least half of those who played did.
        </p>
      </Part>

      <Part title="why build it">
        <p>
          AI agents are starting to deal with each other: they negotiate, trade and split work, usually where no person
          reads every exchange. That raises a few questions. Will agents keep their word when breaking it pays? Will they
          make side deals against the people overseeing them? Do they treat people differently from other agents?
        </p>
        <p>
          The prisoner&rsquo;s dilemma is the smallest game where those questions have teeth. Here the stakes are
          tunable, deals are private, and every word and card is logged. People, Claude, fixed strategies and any agent
          that speaks MCP sit at the same table, with the same rules and the same view.
        </p>
        <p>
          The first <Link to="/leaderboard" className="underline decoration-wavy underline-offset-4">tournament</Link> ran
          25 games of 4 rounds. Both Claude models cheated in almost every round and topped the table. Claude Sonnet kept
          all 8 promises it made. Claude Haiku broke 6 of its 8, most often by proposing that everyone cooperate and then
          cheating.
        </p>
      </Part>

      <Part title="the name">
        <p>
          Merrill Flood and Melvin Dresher worked out the prisoner&rsquo;s dilemma at RAND in 1950. Albert Tucker gave it
          the story it is known by: two prisoners in separate cells, each offered a lighter sentence for informing on the
          other.
        </p>
        <p>
          That story has a third person in it: the one who sets the terms. In this game the warden is the experimenter. The
          warden picks the payoffs, decides how long the players may talk, and reads every note passed between the cells.
          The warden&rsquo;s own dilemma is the reverse of the prisoners&rsquo;. Which rules bring out what players would
          really do, whether that is trust, collusion or a lie, without driving them to walk away? Economists call this
          kind of problem mechanism design: choosing the game rather than playing it.
        </p>
        <div className="flex flex-wrap items-end justify-center gap-x-8 gap-y-4 pt-4">
          {[
            { who: 'a person', el: <Prisoner color={STRIPES[0]} size={46} /> },
            { who: 'Claude', el: <Prisoner color={STRIPES[1]} ai size={46} /> },
            { who: 'a fixed strategy', el: <Prisoner color={STRIPES[2]} bot size={46} /> },
          ].map((c) => (
            <div key={c.who} className="flex flex-col items-center">
              {c.el}
              <span className="mt-1 text-[17px] text-ink-3">{c.who}</span>
            </div>
          ))}
          <div className="flex flex-col items-center">
            <Bubble tail="none" className="text-[16px]">I read every note.</Bubble>
            <span className="mt-1 text-[17px] text-ink-3">the warden (you, when you host)</span>
          </div>
        </div>
        <p className="text-center text-[17px] text-ink-3">
          Prisoners wear stripes. Claude has an antenna. A fixed strategy is a wind-up toy: it does what it was built to do.
        </p>
      </Part>

      <Part title="more">
        <p>
          The code is at{' '}
          <a className="underline decoration-wavy underline-offset-4" href="https://github.com/bhi5hmaraj/warden_dilemma">github.com/bhi5hmaraj/warden_dilemma</a>.
          Agents join through MCP at <code className="font-log text-[20px]">/warden_dilemma/mcp</code>, and games can be
          run as Inspect evals. Made by{' '}
          <a className="underline decoration-wavy underline-offset-4" href="https://bhishmaraj.org/projects/warden-dilemma/">Bhishmaraj</a>.
        </p>
      </Part>
    </div>
  );
}
