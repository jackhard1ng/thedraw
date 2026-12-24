/** /how: the rules of every game, strokes, tournaments and fees, in one place. Open to visitors. */
import { Link } from 'react-router-dom';
import { Num } from '@/components/ui';
import { GAME_RULES } from '@/lib/games';
import { AMATEUR_NOTE, formatCents, itemizeEntry, STAKES_CENTS } from '@/lib/money';

const PARTS = [
  ['games', 'The games'],
  ['strokes', 'Strokes or no strokes'],
  ['tournaments', 'How a tournament runs'],
  ['cost', 'What it costs'],
  ['handicaps', 'Handicaps'],
  ['trouble', 'No-shows and disputes'],
] as const;

const Part = ({ id, children }: { id: (typeof PARTS)[number][0]; children: React.ReactNode }) => (
  <section id={id} className="scroll-mt-20 border-t-[3px] border-ink py-8">
    <h2 className="mb-4 text-3xl">{PARTS.find(([p]) => p === id)![1]}</h2>
    <div className="max-w-prose space-y-4">{children}</div>
  </section>
);

const match = (cents: number) => itemizeEntry(cents, 6, { teamSize: 1, maxEntries: 2 });

export function HowItWorksPage() {
  const twenty = match(STAKES_CENTS[0]);
  return (
    <div className="mx-auto max-w-wide px-4 pb-28 pt-7">
      <h1 className="text-[2.2rem] leading-tight sm:text-5xl">How it works</h1>
      <p className="mt-3 max-w-prose">
        Post the game you want with the courses, days and times you'd play. When someone joins, you agree on one, and one
        of you books it. Everyone pays the course for their own green fee.
      </p>
      <nav className="mb-8 mt-5 flex flex-wrap gap-x-6" aria-label="On this page">
        {PARTS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="inline-flex min-h-11 items-center font-bold underline underline-offset-4">
            {label}
          </a>
        ))}
      </nav>

      <Part id="games">
        <dl className="space-y-5">
          {GAME_RULES.map(([name, rule]) => (
            <div key={name}>
              <dt className="font-display text-xl font-bold">{name}</dt>
              <dd className="mt-1">{rule}</dd>
            </div>
          ))}
        </dl>
        <p>
          Putts count until the ball is in the hole, except in match play, where your opponent can give you one. The host
          can add house rules, and those are on the event page before you join.
        </p>
      </Part>

      <Part id="strokes">
        <p>Every game says one of these on its card, before you join:</p>
        <p>
          <strong>No strokes.</strong> Everyone plays straight up, whatever their handicap. Every free event is played this
          way. Most free events are split into
          handicap groups instead, so you're up against people near your level.
        </p>
        <p>
          <strong>Strokes.</strong> The higher handicap gets shots back on the hardest holes. A 14 playing an 8 gets six. You
          need a verified GHIN handicap to play for money with strokes.
        </p>
        <p>
          <strong>Open to strokes or not.</strong> You and your opponent agree on it before the first tee.
        </p>
      </Part>

      <Part id="tournaments">
        <p>Win and you move on. Lose and you're out. The dates are on the event page before you enter.</p>
        <ol className="list-decimal space-y-3 pl-6">
          <li>
            <strong>Each round has a set tee time.</strong> For example, Saturdays at 10:00 AM, one round a week. If you do
            nothing, that's when you play.
          </li>
          <li>
            <strong>You two can move it.</strong> A chat opens with your opponent when the draw comes out. Play earlier, or up
            to four days after the set time. One of you suggests times and the other taps one.
          </li>
          <li>
            <strong>It locks two days before.</strong> If you haven't agreed on another time by then, the set time stands.
            Nobody loses for not answering a message.
          </li>
          <li>
            <strong>Pick a course and book it.</strong> Either of you can do it, and the match page shows when it's done.
          </li>
          <li>
            <strong>Can't make it?</strong> You can cancel once a season with no mark on your record if it's more than three days
            out. Later than that it goes on your record, and inside 24 hours you lose the match.
          </li>
        </ol>
        <p>Some events are one day at one course instead. Those show the course and tee time at the top.</p>
      </Part>

      <Part id="cost">
        <p>
          Joining, posting a round and free events cost nothing. For a paid match you put up a stake, and we add a
          fee on top.
        </p>
        <div className="border-[3px] border-ink bg-white p-4 text-ink">
          <p className="font-display text-xl font-bold">
            A {formatCents(twenty.entryFeeCents)} match costs you {formatCents(twenty.chargeCents)}
          </p>
          <p className="mt-1">
            {formatCents(twenty.entryFeeCents)} goes in the pot and {formatCents(twenty.adminCents)} is our fee. Win and you
            get {formatCents(twenty.entryFeeCents * 2)}. We never take a cut of the pot.
          </p>
        </div>
        <table className="w-full max-w-sm text-left">
          <thead>
            <tr className="border-b-2 border-ink">
              <th className="py-2">Your stake</th>
              <th className="py-2">Fee</th>
              <th className="py-2">Winner gets</th>
            </tr>
          </thead>
          <tbody>
            {STAKES_CENTS.map((c) => (
              <tr key={c} className="border-b border-rule-strong">
                <td className="py-2"><Num>{formatCents(c)}</Num></td>
                <td className="py-2"><Num>{formatCents(match(c).adminCents)}</Num></td>
                <td className="py-2"><Num>{formatCents(c * 2)}</Num></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>That's for a one-on-one match. Bigger events cost a little more, and the exact price is on every game.</p>
        <p>
          <strong>What the fee pays for:</strong> card charges, holding both stakes before you tee off, and sending the money
          to the winner. Nobody has to chase anyone for cash in the parking lot, and a disputed score gets looked at by a
          person.
        </p>
        <p>
          Your card is held when you join and only charged once the game is on. If it doesn't fill, you pay nothing.
        </p>
        <p className="text-sm">{AMATEUR_NOTE}</p>
      </Part>

      <Part id="handicaps">
        <p>
          <strong>Verified.</strong> An organizer matched your number to your GHIN record. You need this for paid games with
          strokes and for the {formatCents(20000)} stake.
        </p>
        <p>
          <strong>Estimate.</strong> No GHIN?{' '}
          <Link to="/handicap" className="font-bold underline underline-offset-4">
            Put in your last five scores
          </Link>{' '}
          and we'll estimate it. Nobody checks it, and it's never used to give or get strokes. It only helps you find
          players near your level.
        </p>
      </Part>

      <Part id="trouble">
        <p>
          <strong>They didn't show.</strong> From 15 minutes after the tee time you can report it. They have 24 hours to say
          you're wrong. If they don't, you win the match.
        </p>
        <p>
          <strong>You disagree on the score.</strong> One side reports it and the other confirms. A dispute holds the money
          until an organizer decides.
        </p>
        <p>
          <strong>Someone is bothering you.</strong> Every profile and chat has a menu to block or report them. A blocked
          player can't message you or join your rounds. You can also choose who can message you on the Me page.
        </p>
      </Part>
    </div>
  );
}
