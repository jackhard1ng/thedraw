/**
 * Instant events (addendum §2) — "start a Sunday game" in under a minute.
 * A member picks a pre-approved template, sets course/date/fee within the
 * template's bounds, chooses a payout shape from its allowed list, and the
 * event is live immediately: published purse, itemized fee, real tournament.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Field, Num, SectionHeader, Spinner } from '@/components/ui';
import { useFormats } from './useTournaments';
import { dollarsToCents, formatCents, itemizeEntry, splitPurse } from '@/lib/money';
import { createInstantEvent } from '@/lib/callable';
import { TEE_TIME_NOTE } from '@/lib/teeTime';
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
};

export function InstantEventPage() {
  const { profile } = useAuth();
  const nav = useNavigate();
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [tpl, setTpl] = useState<Template | null>(null);
  const formats = useFormats();
  const [course, setCourse] = useState<CoursePick | null>(null);
  const [startsAt, setStartsAt] = useState('');
  const [fee, setFee] = useState('');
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

  // A 2-player template is a heads-up money match — tailor the copy.
  const isHeadsUp = !!tpl && tpl.fieldSize === 2;
  // The heads-up match first, then by field.
  const sortedTemplates = templates && [...templates].sort((a, b) => a.fieldSize - b.fieldSize);
  let feeCents = 0;
  let feeError: string | null = null;
  if (tpl && fee) {
    try {
      feeCents = dollarsToCents(fee);
      if (feeCents % 100 !== 0) feeError = 'Use a whole dollar amount.';
      else if (feeCents < tpl.entryFeeMinCents || feeCents > tpl.entryFeeMaxCents) {
        feeError = `Between ${formatCents(tpl.entryFeeMinCents)} and ${formatCents(tpl.entryFeeMaxCents)}.`;
      }
    } catch {
      feeError = 'Enter a dollar amount.';
    }
  }

  const valid =
    !!tpl && !!startsAt && !feeError && !!shape && feeCents > 0;
  const item = tpl && feeCents ? itemizeEntry(feeCents, tpl.adminFeePercent, { teamSize: formats[tpl.formatId]?.teamSize ?? 1, maxEntries: tpl.fieldSize }) : null;
  const pool = item && tpl ? item.prizeCents * tpl.fieldSize : 0;
  const shapeShares = shape ? SHAPE_LABEL[shape]?.shares ?? [] : [];
  const prizes = pool && shapeShares.length ? splitPurse(pool, shapeShares) : [];

  async function submit() {
    if (!tpl || !valid) return;
    setBusy(true);
    setError(null);
    try {
      const res = await createInstantEvent({
        templateId: tpl.id,
        placeId: course?.placeId ?? null,
        startsAt: new Date(startsAt).getTime(),
        entryFeeCents: feeCents,
        payoutShape: shape,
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
        Pick a template, set the details, and it's live, a real game with a
        published purse and an itemized platform fee. Challenge one person to a{' '}
        <span className="text-ink">heads-up match</span>, or spin up a small
        tournament. You can play in it.
      </p>

      {/* 1. Template */}
      <div className="space-y-2">
        {templates === null && <p className="text-sm text-ink-faint">Loading templates…</p>}
        {sortedTemplates?.map((t) => (
          <Card
            key={t.id}
            onClick={() => {
              setTpl(t);
              setShape(t.allowedPayoutShapes[0] ?? '');
            }}
            className={`p-3 ${tpl?.id === t.id ? 'border-tournament ring-1 ring-tournament' : ''}`}
          >
            <div className="flex items-center justify-between">
              <span className="font-display">{t.name}</span>
              <span className="text-xs text-ink-faint">
                <Num>{t.fieldSize}</Num>{' '}
                {t.formatId.toLowerCase().includes('scramble') ? 'teams' : 'players'}
              </span>
            </div>
            <p className="mt-1 text-xs text-ink-faint">
              Stake {formatCents(t.entryFeeMinCents)} to {formatCents(t.entryFeeMaxCents)}
            </p>
          </Card>
        ))}
        {templates?.length === 0 && (
          <p className="text-sm text-ink-faint">No templates in your market yet.</p>
        )}
      </div>

      {tpl && (
        <div className="mt-6 space-y-5">
          <Field label="Course">
            <CourseSearch onSelect={setCourse} />
            {course && <p className="mt-1 text-sm text-pine">Selected: {course.name}</p>}
          </Field>

          <Field label="Name this game (optional)" hint="So your crew spots it in the list.">
            <input
              className="field-input"
              placeholder={tpl.name}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>

          <div className="grid grid-cols-2 gap-4">
            <Field label="Tee time">
              <input
                type="datetime-local"
                className="field-input tnum"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
              />
            </Field>
            <Field label="Stake" hint={feeError ?? undefined}>
              <input
                className="field-input tnum"
                inputMode="numeric"
                placeholder="$50"
                value={fee}
                onChange={(e) => setFee(e.target.value)}
              />
            </Field>
          </div>

          {isHeadsUp && (
            <p className="rounded-sm border border-tournament/30 bg-tournament/5 p-3 text-xs text-ink-soft">
              <span className="text-ink">Heads-up match.</span> You and one
              opponent. It's net match play. The higher handicap gets strokes,
              so a 4 and a 14 play an even game. The winner gets the
              whole pot. The fee is added on top when you enter.
            </p>
          )}

          {tpl.netCapable && (
            <p className="rounded-sm border border-pine/30 bg-pine/5 p-3 text-xs text-ink-soft">
              This game pays <span className="text-ink">two divisions</span>:
              low gross and low net (handicaps applied). The payout below is
              split evenly between them, so your higher-handicap buddies have a
              real shot. Net uses the course rating when it's on file, otherwise
              your full index.
            </p>
          )}

          <Field label="Payout shape">
            <div className="flex gap-2">
              {tpl.allowedPayoutShapes.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setShape(s)}
                  className={`btn flex-1 ${
                    shape === s ? 'bg-ink text-paper' : 'border border-rule-strong text-ink-soft'
                  }`}
                >
                  {SHAPE_LABEL[s]?.label ?? s}
                </button>
              ))}
            </div>
          </Field>

          {/* The dollar grid, before anyone pays (addendum §3) */}
          {item && prizes.length > 0 && !feeError && (
            <Card className="p-4">
              <p className="text-sm">
                <Num>{item.line}</Num>
              </p>
              <div className="mt-3 space-y-1 text-sm">
                {prizes.map((p, i) => (
                  <div key={i} className="flex justify-between">
                    <span className="text-ink-soft">
                      {i + 1}
                      {['st', 'nd', 'rd'][i] ?? 'th'} place
                    </span>
                    <Num className="text-tournament">{formatCents(p)}</Num>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-ink-faint">
                At a full field of <Num>{tpl.fieldSize}</Num>.{' '}
                {tpl.fieldSizeMin && tpl.fieldSizeMin < tpl.fieldSize ? (
                  <>
                    Runs at <Num>{tpl.fieldSizeMin}</Num>+ players. Cards are
                    charged only if the event runs, and the purse scales with
                    the field.
                  </>
                ) : (
                  <>Charged only if the field fills.</>
                )}
              </p>
            </Card>
          )}

          {error && <p className="text-sm text-tournament">{error}</p>}

          <p className="rounded-sm border border-rule p-3 text-xs text-ink-faint">
            <span className="text-ink">How the money works:</span> each
            player's stake plus the fee is <span className="text-ink">held on their card, not charged</span>.
            It's captured only once the field locks and the game is on;{' '}
            {isHeadsUp ? 'the winner gets the whole pot' : 'every stake is paid out per the grid above'}. If it doesn't fill, every hold is released
            and nobody pays.
          </p>
          <p className="text-sm text-ink">{TEE_TIME_NOTE} It isn't part of the stake.</p>

          <Button variant="primary" className="w-full" disabled={!valid || busy} onClick={submit}>
            {busy ? 'Creating…' : 'Create game'}
          </Button>
        </div>
      )}
    </div>
  );
}
