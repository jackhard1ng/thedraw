/**
 * Start a game (addendum §2): pick a game, a course, a tee time, a stake and
 * whether strokes count, and it's open for others to join right away.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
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

interface Template {
  id: string;
  name: string;
  formatId: string;
  fieldSize: number;
  fieldSizeMin?: number; // runs at this many; caps at fieldSize
  indexRange?: [number, number] | null;
  entryFeeMinCents: number;
  entryFeeMaxCents: number;
  allowedPayoutShapes: string[];
  adminFeePercent: number;
  netCapable?: boolean;
  active: boolean;
}

const SHAPE_LABEL: Record<string, { label: string; shares: number[] }> = {
  winnerTakeAll: { label: 'Winner take all', shares: [100] },
  '70_30': { label: '70 / 30', shares: [70, 30] },
  '60_30_10': { label: '60 / 30 / 10', shares: [60, 30, 10] },
  skins: { label: 'Skins', shares: [] },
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
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const marketId = profile?.marketId ?? 'kc';
  // Player games are paid only, so there is nothing to start until the city
  // has paid play switched on.
  const [paidOpen, setPaidOpen] = useState<boolean | null>(null);
  useEffect(
    () =>
      onSnapshot(
        doc(db, 'markets', marketId),
        (snap) => setPaidOpen(snap.data()?.paidEventsEnabled === true),
        () => setPaidOpen(false),
      ),
    [marketId],
  );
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

  const teamSizeOf = (t: Template) => formats[t.formatId]?.teamSize ?? 1;
  const teamSize = tpl ? teamSizeOf(tpl) : 1;
  const format = tpl ? formats[tpl.formatId] : undefined;
  const isMatch = !!tpl && tpl.fieldSize === 2;
  const isSkins = format?.scoring === 'skins';
  const allowance = format?.handicapAllowance as { type?: string } | null | undefined;
  const strokesMatter = isMatch || !!tpl?.netCapable || (!!allowance && allowance.type !== 'none');
  // One group or one match: worth being picky. A bigger field needs the numbers.
  const canLimit = !!tpl && tpl.fieldSize <= 4 && !tpl.indexRange;
  /** Why this player can't start a game made for a handicap band. */
  const whyNot = (t: Template) =>
    !t.indexRange
      ? null
      : mine < t.indexRange[0] || mine > t.indexRange[1]
        ? `For handicaps ${rangeLabel(t.indexRange)}`
        : verified
          ? null
          : 'Needs a verified GHIN handicap';
  // One-on-one matches first, then by how many play.
  const sortedTemplates = templates && [...templates].sort((a, b) => a.fieldSize * teamSizeOf(a) - b.fieldSize * teamSizeOf(b));

  const startMs = startsAt ? new Date(startsAt).getTime() : 0;
  const hour = startsAt ? Number(startsAt.slice(11, 13)) : 12;
  const timeError =
    startMs && startMs < Date.now() + 30 * 60_000
      ? 'Pick a time at least 30 minutes from now.'
      : hour < 5 || hour >= 20
        ? 'Pick a time between 5 AM and 8 PM.'
        : null;

  const feeCents = (stake ?? 0) * teamSize; // the entry fee is per side
  const valid = !!tpl && !!course && !!startsAt && !timeError && !!shape && feeCents > 0;
  // What one player pays. Partners each pay their own.
  const item = tpl && stake ? itemizeEntry(stake, tpl.adminFeePercent, { teamSize: 1, maxEntries: tpl.fieldSize }) : null;
  const pool = tpl ? feeCents * tpl.fieldSize : 0;
  const shapeShares = shape ? SHAPE_LABEL[shape]?.shares ?? [] : [];
  const prizes = pool && shapeShares.length ? splitPurse(pool, shapeShares) : [];

  async function submit() {
    if (!tpl || !course || !valid) return;
    setBusy(true);
    setError(null);
    try {
      await ensureCourse(course); // the game can only point at a course that's on file
      const res = await createInstantEvent({
        templateId: tpl.id,
        placeId: course.placeId,
        startsAt: startMs,
        entryFeeCents: feeCents,
        payoutShape: shape,
        strokes: strokesMatter ? strokes : 'none',
        within: canLimit && within ? within : null,
        ...(name.trim() ? { name: name.trim() } : {}),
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
        Pick a game, set the stake, and it opens for others to join.
      </p>

      <div className="space-y-2">
        {templates === null && <p className="text-sm text-ink-faint">Loading games…</p>}
        {sortedTemplates?.map((t) => {
          const size = teamSizeOf(t);
          const count = t.fieldSizeMin && t.fieldSizeMin < t.fieldSize ? `${t.fieldSizeMin} to ${t.fieldSize}` : t.fieldSize;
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
                if (t.fieldSize !== 2 && picked === 'either') setStrokes('full');
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-md border p-3 text-left disabled:opacity-60 ${
                on ? 'border-tournament ring-1 ring-tournament' : 'border-rule hover:border-rule-strong'
              }`}
            >
              <span>
                <span className="block font-display text-ink">{t.name}</span>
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
          {isSkins && (
            <p className="text-sm text-ink-soft">
              Every hole is worth a skin. The lowest score on a hole wins it, and a tie means nobody does. The pot is
              split evenly between all the skins won.
            </p>
          )}

          <Field label="Course" group>
            <CourseSearch onSelect={setCourse} />
            {course && <p className="mt-1 text-sm text-pine">Playing {course.name}</p>}
          </Field>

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
            <StrokesPicker value={strokes} onPick={setStrokes} allowEither={isMatch} locked={!verified} />
          )}

          {canLimit && <WithinPicker mine={mine} value={within} onPick={setWithin} />}

          {!isSkins && tpl.netCapable && strokes !== 'none' && (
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
                {isSkins ? (
                  <div className="flex justify-between">
                    <span className="text-ink-soft">Pot, split over the skins won</span>
                    <Num className="text-tournament">{formatCents(pool)}</Num>
                  </div>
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
              {!isMatch && (
                <p className="mt-2 text-sm text-ink-soft">
                  That's with all <Num>{tpl.fieldSize}</Num> in.
                  {tpl.fieldSizeMin && tpl.fieldSizeMin < tpl.fieldSize ? (
                    <>
                      {' '}
                      It runs with <Num>{tpl.fieldSizeMin}</Num> or more, and the pot is whatever they put in.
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
