/**
 * Start a game (addendum §2): pick a game, a course, a tee time, a stake and
 * whether strokes count, and it's open for others to join right away.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Choice, Field, Num, SectionHeader, Spinner } from '@/components/ui';
import { useFormats } from './useTournaments';
import { formatCents, itemizeEntry, splitPurse } from '@/lib/money';
import { formatTeeTime, toLocalInput } from '@/lib/format';
import { createInstantEvent, ensureCourse } from '@/lib/callable';
import { TEE_TIME_NOTE } from '@/lib/teeTime';
import { isGhinVerified, rangeLabel } from '@/lib/handicap';
import { StakePicker, StrokesPicker, WithinPicker, type Within } from './GameChoices';
import type { StrokesSetting } from '@/types/models';
import { CourseSearch, type CoursePick } from '@/features/courses/CourseSearch';
import { feeCents as guestFeeCents, HostClubFields, NO_TERMS, termsOk, type HostTerms } from '@/features/hosting/HostClub';
import { loadCourseName } from '@/features/courses/useCourseName';
import { usePost } from '@/features/board/useRoundPosts';
import { usePaidOpen } from '@/lib/usePaidOpen';
import { WHY_MATCH_PLAY, gameRules, potLines, potNote } from '@/lib/games';
import { isHoleGame } from '@/lib/holegames';

interface Template {
  id: string;
  name: string;
  formatId: string;
  fieldSize: number;
  fieldSizeMin?: number; // runs at this many; caps at fieldSize
  sizes?: number[]; // the creator picks how many can play
  indexRange?: [number, number] | null;
  entryFeeMinCents: number;
  entryFeeMaxCents: number;
  allowedPayoutShapes: string[];
  adminFeePercent: number;
  netCapable?: boolean;
  active: boolean;
}

/** The game that matches what a round was posted as. */
const ROUND_GAME: Record<string, string> = {
  singlesMatch: 'headToHead',
  twoVTwo: 'twoVTwoBestBall',
  scramble: 'twoVTwoScramble',
  skins: 'skins',
};

const SHAPE_LABEL: Record<string, { label: string; shares: number[] }> = {
  winnerTakeAll: { label: 'Winner take all', shares: [100] },
  '70_30': { label: '70 / 30', shares: [70, 30] },
  '60_30_10': { label: '60 / 30 / 10', shares: [60, 30, 10] },
  skins: { label: 'Skins', shares: [] },
  game: { label: 'By the game', shares: [] },
};

export function InstantEventPage() {
  const { profile } = useAuth();
  const nav = useNavigate();
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [tpl, setTpl] = useState<Template | null>(null);
  const formats = useFormats();
  const [course, setCourse] = useState<CoursePick | null>(null);
  const [startsAt, setStartsAt] = useState('');
  const [stake, setStake] = useState<number | null>(null); // per player
  const verified = isGhinVerified(profile?.handicap);
  const mine = profile?.handicap?.index ?? 0;
  const [picked, setStrokes] = useState<StrokesSetting>('full');
  const strokes = verified ? picked : 'none';
  const [within, setWithin] = useState<Within>(8);
  const [shape, setShape] = useState('');
  const [size, setSize] = useState(4);
  const [lowRound, setLowRound] = useState(false);
  const [closest, setClosest] = useState(''); // hole number, or '' for none
  const [terms, setTerms] = useState<HostTerms>(NO_TERMS);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const marketId = profile?.marketId ?? 'kc';
  // Player games are paid only, so there is nothing to start until the city
  // has paid play switched on.
  const paidOpen = usePaidOpen(marketId);
  useEffect(() => {
    const q = query(
      collection(db, 'eventTemplates'),
      where('marketId', '==', marketId),
      where('active', '==', true),
    );
    return onSnapshot(
      q,
      (snap) =>
        setTemplates(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Template, 'id'>) }))
            .filter((t) => t.entryFeeMaxCents > 0),
        ),
      () => setTemplates([]),
    );
  }, [marketId]);

  // Started from a round: the game, course, time and stake are already agreed.
  const roundId = useSearchParams()[0].get('round');
  const { post: round } = usePost(roundId ?? undefined);
  const [filled, setFilled] = useState(false);
  useEffect(() => {
    if (!round || !templates || filled) return;
    setFilled(true);
    const t = templates.find((x) => x.id === ROUND_GAME[round.format] || x.formatId === ROUND_GAME[round.format]);
    if (t) {
      setTpl(t);
      setShape(t.allowedPayoutShapes[0] ?? '');
      if (t.sizes?.includes(round.slotsFilled)) setSize(round.slotsFilled);
    }
    if (round.wantsStakeCents) setStake(round.wantsStakeCents);
    if (round.timing.fixedTime) setStartsAt(toLocalInput(round.timing.fixedTime.toMillis()));
    setWithin(0); // they've already found each other
    const placeId = round.course.placeId;
    if (placeId) void loadCourseName(placeId).then((n) => n && setCourse({ placeId, name: n, address: '', location: null }));
  }, [round, templates, filled]);

  const teamSizeOf = (t: Template) => formats[t.formatId]?.teamSize ?? 1;
  const teamSize = tpl ? teamSizeOf(tpl) : 1;
  const format = tpl ? formats[tpl.formatId] : undefined;
  const isMatch = !!tpl && tpl.fieldSize === 2;
  // Only match play has a rules step where two sides can still settle the strokes.
  const canLeaveOpen = isMatch && format?.scoring === 'matchPlay';
  const isSkins = format?.scoring === 'skins';
  const ownSplit = isHoleGame(format?.scoring); // the game decides who gets what
  const club = course?.isPrivate ? course : null;
  const sizes = (tpl?.sizes ?? []).filter((n) => !club || n <= 4);
  const players = tpl ? (tpl.sizes ? (sizes.includes(size) ? size : sizes[0]) : tpl.fieldSize) : 0;
  // Mirrors createInstantEvent.
  const runsWith = tpl ? (tpl.sizes && players > 4 ? players / 2 + 1 : (tpl.fieldSizeMin ?? tpl.fieldSize)) : 0;
  const sidePots = isSkins && (lowRound || closest) ? { lowRound, closestHole: closest ? Number(closest) : null } : null;
  const allowance = format?.handicapAllowance as { type?: string } | null | undefined;
  const strokesMatter = allowance?.type !== 'none' && (isMatch || !!tpl?.netCapable || !!allowance);
  // One group or one match: worth being picky. A bigger field needs the numbers.
  const canLimit = !!tpl && players <= 4 && !tpl.indexRange;
  /** Why this player can't start a game made for a handicap band. */
  const whyNot = (t: Template) =>
    !t.indexRange
      ? null
      : mine < t.indexRange[0] || mine > t.indexRange[1]
        ? `For handicaps ${rangeLabel(t.indexRange)}`
        : verified
          ? null
          : 'Needs a verified GHIN handicap';
  const matchPlay = (t: Template) => formats[t.formatId]?.scoring === 'matchPlay';
  // Match play first, then by how many play.
  const sortedTemplates = templates && [...templates].sort((a, b) => Number(matchPlay(b)) - Number(matchPlay(a)) || a.fieldSize * teamSizeOf(a) - b.fieldSize * teamSizeOf(b));

  const startMs = startsAt ? new Date(startsAt).getTime() : 0;
  const hour = startsAt ? Number(startsAt.slice(11, 13)) : 12;
  const timeError =
    startMs && startMs < Date.now() + 30 * 60_000
      ? 'Pick a time at least 30 minutes from now.'
      : hour < 5 || hour >= 20
        ? 'Pick a time between 5 AM and 8 PM.'
        : null;

  const feeCents = (stake ?? 0) * teamSize; // the entry fee is per side
  const valid = !!tpl && !!course && !!startsAt && !timeError && !!shape && feeCents > 0 && (!club || (termsOk(terms) && players <= 4 && teamSize === 1));
  // What one player pays. Partners each pay their own.
  const item = tpl && stake ? itemizeEntry(stake, tpl.adminFeePercent, { teamSize: 1, maxEntries: players }) : null;
  const pool = tpl ? feeCents * players : 0;
  const pots = pool ? potLines(format?.scoring, pool, sidePots) : null;
  const shapeShares = shape ? SHAPE_LABEL[shape]?.shares ?? [] : [];
  const prizes = pool && shapeShares.length ? splitPurse(pool, shapeShares) : [];

  async function submit() {
    if (!tpl || !course || !valid) return;
    setBusy(true);
    setError(null);
    try {
      if (!roundId) await ensureCourse(course); // the game can only point at a course that's on file
      const res = await createInstantEvent({
        templateId: tpl.id,
        placeId: course.placeId,
        startsAt: startMs,
        entryFeeCents: feeCents,
        payoutShape: shape,
        strokes: strokesMatter ? strokes : 'none',
        within: canLimit && within ? within : null,
        players,
        sidePots,
        hosting: club ? { isMember: terms.isMember, guestFeeCents: guestFeeCents(terms) } : null,
        ...(name.trim() ? { name: name.trim() } : {}),
        roundPostId: roundId,
      });
      // ?join=1 starts the creator's own entry (and card hold) on arrival.
      nav(`/tournaments/${res.data.tournamentId}?join=1`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  if (paidOpen === null) return <Spinner />;
  if (!paidOpen) {
    return (
      <div className="mx-auto max-w-sheet px-4 py-6">
        <SectionHeader>Start a game</SectionHeader>
        <Card className="p-5">
          <p className="text-lg text-ink">Paid matches aren't open yet.</p>
          <p className="mt-2 text-sm text-ink-soft">
            When they open, you'll pick a game, set the stake and get paid automatically if you win. Until then, find
            people to play with on the board or enter a free event from The Draw.
          </p>
          <div className="mt-4 flex gap-3">
            <Button variant="primary" className="flex-1" onClick={() => nav('/')}>
              Go to the board
            </Button>
            <Button variant="ghost" className="flex-1" onClick={() => nav('/tournaments')}>
              See events
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <SectionHeader>Start a game</SectionHeader>
      <p className="mb-5 text-sm text-ink-soft">
        {roundId ? (
          <>
            For the people in <Link to={`/post/${roundId}`} className="font-bold underline underline-offset-4">your round</Link>. They get a link to join when you start it.
          </>
        ) : (
          'Pick a game, set the stake, and it opens for others to join.'
        )}
      </p>

      {!roundId && <p className="mb-3 text-sm">We recommend match play. {WHY_MATCH_PLAY}</p>}
      <div className="space-y-2">
        {templates === null && <p className="text-sm text-ink-faint">Loading games…</p>}
        {(roundId && tpl ? [tpl] : sortedTemplates)?.map((t) => {
          const size = teamSizeOf(t);
          const most = Math.max(t.fieldSize, ...(t.sizes ?? []));
          const count = t.fieldSizeMin && t.fieldSizeMin < most ? `${t.fieldSizeMin} to ${most}` : most;
          const on = tpl?.id === t.id;
          const blocked = whyNot(t);
          return (
            <button
              key={t.id}
              type="button"
              aria-pressed={on}
              disabled={!!blocked}
              onClick={() => {
                setTpl(t);
                setShape(t.allowedPayoutShapes[0] ?? '');
                if (stake && stake * size > t.entryFeeMaxCents) setStake(null);
                if (picked === 'either') setStrokes('full');
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-md border p-3 text-left disabled:opacity-60 ${
                on ? 'border-tournament ring-1 ring-tournament' : 'border-rule hover:border-rule-strong'
              }`}
            >
              <span>
                <span className="block font-display text-ink">{t.name}</span>
                {matchPlay(t) && !blocked && <span className="block text-sm font-semibold">Recommended</span>}
                {blocked && <span className="block text-sm text-ink-soft">{blocked}</span>}
              </span>
              <span className="shrink-0 text-sm text-ink-soft">
                <Num>{count}</Num> {size > 1 ? `teams of ${size}` : 'players'}
              </span>
            </button>
          );
        })}
        {templates?.length === 0 && <p className="text-sm text-ink-faint">No games to start here yet.</p>}
      </div>

      {tpl && (
        <div className="mt-6 space-y-5">
          {gameRules(format) && <p className="text-sm text-ink-soft">{gameRules(format)}{allowance?.type === 'none' && ' No handicap strokes.'}</p>}

          {sizes.length > 1 && (
            <Field
              label="How many can play"
              hint={players > 4 ? `Groups of up to four, so book ${Math.ceil(players / 4)} tee times in a row.` : 'One group.'}
              group
            >
              <Choice options={sizes.map((n) => ({ value: n, label: String(n) }))} value={players} onPick={setSize} />
            </Field>
          )}

          <Field label="Course" group>
            <CourseSearch onSelect={setCourse} />
            {course && <p className="mt-1 text-sm text-pine">Playing {course.name}</p>}
          </Field>
          {club &&
            (teamSize > 1 || tpl.fieldSize > 4 ? (
              <p className="text-sm text-error">
                {club.name} is a private club. Games there are for one group of up to four, each playing for themselves, so
                pick a different game or course.
              </p>
            ) : (
              <HostClubFields courseName={club.name} value={terms} onChange={setTerms} />
            ))}

          <div>
            <Field label="Tee time">
              <input
                type="datetime-local"
                className="field-input tnum"
                min={toLocalInput(Date.now())}
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
              />
            </Field>
            {timeError && <p className="mt-1 text-sm text-error">{timeError}</p>}
          </div>

          <StakePicker
            value={stake}
            onPick={setStake}
            minCents={tpl.entryFeeMinCents / teamSize}
            maxCents={tpl.entryFeeMaxCents / teamSize}
          />

          {strokesMatter && (
            <StrokesPicker value={strokes} onPick={setStrokes} allowEither={canLeaveOpen} locked={!verified} />
          )}

          {canLimit && <WithinPicker mine={mine} value={within} onPick={setWithin} />}

          {isSkins && (
            <Field label="Side pots" hint="Each one takes a quarter of the stakes. The rest is for skins." group>
              <label className="flex items-center gap-2 py-1 text-ink">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-tournament"
                  checked={lowRound}
                  onChange={(e) => setLowRound(e.target.checked)}
                />
                Low round
              </label>
              <label className="flex items-center gap-2 py-1 text-ink">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-tournament"
                  checked={closest !== ''}
                  onChange={(e) => setClosest(e.target.checked ? '3' : '')}
                />
                Closest to the pin
              </label>
              {closest !== '' && (
                <label className="mt-1 flex items-center gap-2 text-sm text-ink-soft">
                  On hole
                  <select className="field-input w-20" value={closest} onChange={(e) => setClosest(e.target.value)}>
                    {Array.from({ length: format?.holes ?? 18 }, (_, i) => (
                      <option key={i} value={i + 1}>
                        {i + 1}
                      </option>
                    ))}
                  </select>
                  Pick a par 3.
                </label>
              )}
            </Field>
          )}

          {!ownSplit && tpl.netCapable && strokes !== 'none' && (
            <p className="text-sm text-ink-soft">
              Half the pot goes to the lowest scores and half to the lowest scores after strokes, so everyone has a
              chance.
            </p>
          )}

          {tpl.allowedPayoutShapes.length > 1 && (
            <Field label="How the pot is split" group>
              <Choice
                options={tpl.allowedPayoutShapes.map((s) => ({ value: s, label: SHAPE_LABEL[s]?.label ?? s }))}
                value={shape}
                onPick={setShape}
              />
            </Field>
          )}

          <Field label="Name it (optional)" hint="So your friends can spot it in the list.">
            <input className="field-input" placeholder={tpl.name} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>

          {/* The dollars, before anyone pays (addendum §3) */}
          {item && (
            <Card className="p-4">
              <p className="text-ink">
                <Num>{item.line}</Num>
                {teamSize > 1 && ' (each player pays their own)'}
              </p>
              <div className="mt-3 space-y-1 text-sm">
                {pots ? (
                  pots.map((p) => (
                    <div key={p.label} className="flex justify-between">
                      <span className="text-ink-soft">{p.label}</span>
                      <Num className="text-tournament">{formatCents(p.cents)}</Num>
                    </div>
                  ))
                ) : (
                  prizes.map((p, i) => (
                    <div key={i} className="flex justify-between">
                      <span className="text-ink-soft">
                        {prizes.length === 1 ? (teamSize > 1 ? 'Winning team gets' : 'Winner gets') : `${i + 1}${['st', 'nd', 'rd'][i] ?? 'th'} place`}
                      </span>
                      <Num className="text-tournament">{formatCents(p)}</Num>
                    </div>
                  ))
                )}
              </div>
              {pots && <p className="mt-2 text-sm text-ink-soft">{potNote(format?.scoring, sidePots)}</p>}
              {!isMatch && (
                <p className="mt-2 text-sm text-ink-soft">
                  That's with all <Num>{players}</Num> in.
                  {runsWith < players ? (
                    <>
                      {' '}
                      It runs with <Num>{runsWith}</Num> or more, and the pot is whatever they put in.
                    </>
                  ) : null}
                </p>
              )}
              <p className="mt-3 border-t border-rule pt-3 text-sm text-ink-soft">
                Your card is held when you join and only charged if the game is on. Entries close 2 hours before the tee
                time{startMs && !timeError ? `, on ${formatTeeTime(new Date(startMs - 2 * 3_600_000))}` : ''}. If it
                doesn't fill, nobody pays.
              </p>
              <p className="mt-2 text-sm text-ink">{TEE_TIME_NOTE} It isn't part of the stake.</p>
            </Card>
          )}

          {error && <p className="text-sm text-error">{error}</p>}

          <Button variant="primary" className="w-full" disabled={!valid || busy} onClick={submit}>
            {busy ? 'Starting…' : 'Start the game'}
          </Button>
        </div>
      )}
    </div>
  );
}
