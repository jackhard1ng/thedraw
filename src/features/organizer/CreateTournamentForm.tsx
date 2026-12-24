/**
 * Create a tournament (organizer). The UI enforces the legal hard lines (§7):
 *   - the purse is a PERCENTAGE — payout shares must sum to 100 (blocks submit),
 *   - the admin fee is itemized and shown before anything is saved,
 *   - at least two places must be paid (loud warning if only one row),
 *   - the organizer cannot also be a competitor (stated on the form).
 * Paid events prefill DEFAULT_PAID_ELIGIBILITY. Submit creates then publishes.
 */
import { useState } from 'react';
import { WHY_MATCH_PLAY, gameRules } from '@/lib/games';
import { isHoleGame } from '@/lib/holegames';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { Button, Field, Rule, SectionHeader } from '@/components/ui';
import { itemizeEntry } from '@/lib/money';
import { DEFAULT_PAID_ELIGIBILITY } from '@/lib/eligibility';
import { createTournament, publishTournament } from '@/lib/callable';
import { useFormats } from '@/features/tournaments/useTournaments';
import { StakePicker, StrokesPicker } from '@/features/tournaments/GameChoices';
import { rangeLabel } from '@/lib/handicap';
import { HandicapGroups, useHandicapGroups } from './HandicapGroups';
import { HandicapRange, useHandicapRange } from './HandicapRange';
import { PayoutGrid, sharesSum } from '@/features/tournaments/PayoutGrid';
import type {
  Division,
  DivisionMode,
  DoubleDipRule,
  PayoutRow,
  PrizeType,
  TournamentStructure,
} from '@/types/models';

const toMs = (local: string) => (local ? new Date(local).getTime() : 0);

export function CreateTournamentForm() {
  const nav = useNavigate();
  const { profile } = useAuth();
  const formats = useFormats();
  // A Nassau or Split Sixes is for one group, so those start from "Start a game".
  const formatList = Object.values(formats).filter((f) => !f.players).sort((a, b) => Number(b.scoring === 'matchPlay') - Number(a.scoring === 'matchPlay'));

  const [formatId, setFormatId] = useState('singlesMatch');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [stake, setStake] = useState<number | null>(null); // per player
  const [pickedStrokes, setStrokes] = useState<'full' | 'none'>('full');
  const who = useHandicapRange();
  const split = useHandicapGroups(2);
  const [adminFeePercent, setAdminFeePercent] = useState(6);
  // The DEFAULT tournament shape is gross + net divisions (Jack's rule): the
  // gross division crowns the best golf straight up — no strokes — while the
  // net division gives everyone else a real chance. Gross-only is the opt-in.
  const [divisionMode, setDivisionMode] = useState<DivisionMode>('both');
  const [doubleDipRule, setDoubleDipRule] = useState<DoubleDipRule>('onePrizePerPlayer');
  const [prizeType, setPrizeType] = useState<PrizeType>('cashPurse');
  const [structure, setStructure] = useState<TournamentStructure>('bracket');
  const [minEntries, setMinEntries] = useState(8);
  const [maxEntries, setMaxEntries] = useState(32);
  const [opens, setOpens] = useState('');
  const [closes, setCloses] = useState('');
  const [roundDeadlineDays, setRoundDeadlineDays] = useState(7);
  const isAdmin = useAuth().profile?.role === 'admin';
  const [rows, setRows] = useState<PayoutRow[]>([
    { division: 'gross', place: 1, sharePercent: 35 },
    { division: 'gross', place: 2, sharePercent: 15 },
    { division: 'net', place: 1, sharePercent: 35 },
    { division: 'net', place: 2, sharePercent: 15 },
  ]);

  // Prizes put up by the organizer/founder (no pot) — a free launch event
  // still needs to say what it's played for.
  const [prizes, setPrizes] = useState<{ place: number; description: string; value: string }[]>([
    { place: 1, description: '', value: '' },
  ]);

  const [firstRound, setFirstRound] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const format = formats[formatId];
  const isSkins = isHoleGame(format?.scoring);
  const feeCents = (stake ?? 0) * (format?.teamSize ?? 1); // the entry fee is per side
  const free = feeCents === 0;
  // Free events never have strokes. A handicap range is what keeps them fair.
  const strokes = free ? 'none' : pickedStrokes;
  // Only a lowest-score event can pay a second set of prizes after strokes.
  const hasNet = format?.scoring === 'strokePlay' && strokes === 'full';
  const item = itemizeEntry(feeCents, adminFeePercent, {
    teamSize: format?.teamSize ?? 1,
    maxEntries,
  });

  const usesPrizes = free || prizeType === 'sponsoredPrizes';
  const cleanPrizes = prizes
    .filter((p) => p.description.trim())
    .map((p) => ({ place: p.place, description: p.description.trim(), value: p.value.trim() }));
  // Without a net division, every prize goes to the lowest score, or to the match winners.
  const payRows: PayoutRow[] = isSkins ? [] : hasNet ? rows : rows.filter((r) => r.division === 'gross');
  const sum = sharesSum(payRows);
  // A free event has no pot, so the share grid only matters for a cash purse.
  const sharesValid = free || isSkins || Math.abs(sum - 100) < 0.001;
  const tooFewPlaces = payRows.length < 2;

  // A bracket of more than one match runs a round a week from a set tee time.
  const weekly = format?.scoring === 'matchPlay' && structure === 'bracket' && maxEntries > 2;
  const firstRoundOk = !weekly || (!!firstRound && !!closes && toMs(firstRound) - toMs(closes) >= 4 * 86_400_000);

  // Free events can be split by handicap. A lowest-score event runs its groups
  // together; a bracket needs one event for each, since they never play each other.
  const canSplit = free && stake !== null && !!format && !isSkins && format.advancement !== 'roundRobin' && !who.range && !(format.scoring !== 'matchPlay' && structure === 'pods');
  const groups = canSplit ? split.groups : null;
  const perGroup = format?.scoring === 'matchPlay' ? groups : null;

  const valid =
    !!formatId &&
    name.trim().length > 0 &&
    stake !== null &&
    (isAdmin || !free) &&
    sharesValid &&
    who.valid &&
    (!canSplit || split.valid) &&
    firstRoundOk &&
    minEntries >= 2 &&
    maxEntries >= minEntries &&
    !!opens &&
    !!closes &&
    toMs(closes) > toMs(opens);

  function setRow(i: number, patch: Partial<PayoutRow>) {
    setRows((r) => r.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
  }

  async function submit() {
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      const made: string[] = [];
      for (const g of perGroup ?? [null]) {
      const res = await createTournament({
        formatId,
        name: g ? `${name.trim()}, handicaps ${rangeLabel(g)}` : name.trim(),
        description: description.trim(),
        entryFeeCents: feeCents,
        adminFeePercent,
        payoutTable: payRows,
        divisionMode: hasNet ? divisionMode : isSkins && strokes === 'full' ? 'netOnly' : 'grossOnly',
        strokes,
        doubleDipRule,
        prizeType: free ? 'sponsoredPrizes' : prizeType,
        sponsoredPrizes: usesPrizes && cleanPrizes.length ? cleanPrizes : null,
        minEntries,
        maxEntries,
        registrationOpens: toMs(opens),
        registrationCloses: toMs(closes),
        // Paid events carry the standard money-event gate (§5).
        eligibility: {
          ...(free ? {} : DEFAULT_PAID_ELIGIBILITY),
          ...(g ? { indexRange: g, requiresGhinVerified: false } : {}),
          ...(who.range ? { indexRange: who.range, requiresGhinVerified: !free || who.verifiedOnly } : {}),
        },
        structure,
        handicapGroups: perGroup ? null : groups,
        roundDeadlineDays,
        firstRoundAt: weekly ? toMs(firstRound) : null,
      });
      await publishTournament({ tournamentId: res.data.tournamentId });
      made.push(res.data.tournamentId);
      }
      nav(made.length > 1 ? '/tournaments' : `/tournaments/${made[0]}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <SectionHeader>New tournament</SectionHeader>

      <p className="mb-4 rounded-sm border border-rule bg-paper-sunken p-3 text-xs text-ink-soft">
        You can't play in an event you organize. Players see the prizes before they enter.
      </p>

      <div className="space-y-5">
        <Field label="Format">
          <select className="field-input" value={formatId} onChange={(e) => setFormatId(e.target.value)}>
            <option value="">Select a format…</option>
            {formatList.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
                {f.scoring === 'matchPlay' ? ' (recommended)' : ''}
              </option>
            ))}
          </select>
        </Field>

        {format && format.scoring !== 'matchPlay' && <p className="-mt-2 text-sm text-ink-soft">For handicaps of 15 and up, match play works better. {WHY_MATCH_PLAY}</p>}

        <Field label="Name">
          <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>

        <Field label="Description">
          <textarea
            className="field-input min-h-20"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>

        <StakePicker value={stake} onPick={setStake} allowFree={isAdmin} forOthers />
        {free ? (
          stake !== null && <p className="text-sm text-ink-soft">Free events are played without strokes. Split it into handicap groups below to keep it fair.</p>
        ) : (
          <StrokesPicker value={strokes} onPick={(v) => setStrokes(v === 'none' ? 'none' : 'full')} />
        )}

        {canSplit && <HandicapGroups value={split} pairs={(format?.teamSize ?? 1) > 1} bracket={format?.scoring === 'matchPlay'} />}

        <HandicapRange value={who} team={(format?.teamSize ?? 1) > 1} askVerified={free} />

        <Field label="Fee (%)" hint="6 is standard. The exact fee shows below.">
          <input
            type="number"
            className="field-input tnum"
            value={adminFeePercent}
            onChange={(e) => setAdminFeePercent(Number(e.target.value))}
          />
        </Field>

        {!free && (
          <p className="rounded-sm border border-rule bg-paper-raised p-3 text-sm text-ink">
            {item.line}
          </p>
        )}

        <div className="grid grid-cols-2 gap-4">
          <Field label="Min entries" hint="Below this, every hold is released. Nobody is charged.">
            <input
              type="number"
              className="field-input tnum"
              value={minEntries}
              onChange={(e) => setMinEntries(Number(e.target.value))}
            />
          </Field>
          <Field label="Max entries">
            <input
              type="number"
              className="field-input tnum"
              value={maxEntries}
              onChange={(e) => setMaxEntries(Number(e.target.value))}
            />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Registration opens">
            <input
              type="datetime-local"
              className="field-input tnum"
              value={opens}
              onChange={(e) => setOpens(e.target.value)}
            />
          </Field>
          <Field label="Registration closes">
            <input
              type="datetime-local"
              className="field-input tnum"
              value={closes}
              onChange={(e) => setCloses(e.target.value)}
            />
          </Field>
        </div>

        {weekly && (
          <Field
            label="First round tee time"
            hint="Every round after it is a week later at the same time. Players can agree to move their own match, and if they don't, this stands. Has to be at least 4 days after entries close."
          >
            <input type="datetime-local" className="field-input tnum" value={firstRound} onChange={(e) => setFirstRound(e.target.value)} />
            {firstRound && !firstRoundOk && <p className="mt-1 text-sm text-error">Pick a time at least 4 days after entries close.</p>}
          </Field>
        )}

        <div className="grid grid-cols-2 gap-4">
          <Field label="Structure">
            <select
              className="field-input"
              value={structure}
              onChange={(e) => setStructure(e.target.value as TournamentStructure)}
            >
              <option value="bracket">Bracket</option>
              <option value="pods">Pods</option>
            </select>
          </Field>
{!weekly && <Field label="Round deadline (days)">
            <input
              type="number"
              className="field-input tnum"
              value={roundDeadlineDays}
              onChange={(e) => setRoundDeadlineDays(Number(e.target.value))}
            />
          </Field>}
          {hasNet && <Field label="Prizes for">
            <select
              className="field-input"
              value={divisionMode}
              onChange={(e) => setDivisionMode(e.target.value as DivisionMode)}
            >
              <option value="grossOnly">Lowest score</option>
              <option value="netOnly">Lowest after strokes</option>
              <option value="both">Both</option>
            </select>
          </Field>}
          <Field label="Prize type">
            <select
              className="field-input"
              value={prizeType}
              onChange={(e) => setPrizeType(e.target.value as PrizeType)}
            >
              <option value="cashPurse">Cash purse</option>
              <option value="sponsoredPrizes">Sponsored prizes</option>
            </select>
          </Field>
          <Field label="Double-dip rule">
            <select
              className="field-input"
              value={doubleDipRule}
              onChange={(e) => setDoubleDipRule(e.target.value as DoubleDipRule)}
            >
              <option value="onePrizePerPlayer">One prize per player</option>
              <option value="exclusiveDivisions">Exclusive divisions</option>
            </select>
          </Field>
        </div>

        <Rule />

        {usesPrizes && (
          <div>
            <SectionHeader
              right={
                <button
                  type="button"
                  className="text-xs text-tournament underline"
                  onClick={() =>
                    setPrizes((p) => [...p, { place: p.length + 1, description: '', value: '' }])
                  }
                >
                  + Prize
                </button>
              }
            >
              {free ? 'What it’s played for' : 'Sponsored prizes'}
            </SectionHeader>
            <p className="mb-2 text-xs text-ink-faint">
              Put up by you or a sponsor, not pooled from entry fees. Shown on the
              event page before anyone enters.
            </p>
            <div className="space-y-2">
              {prizes.map((p, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="tnum w-6 text-ink-faint">{p.place}.</span>
                  <input
                    className="field-input flex-1 py-2"
                    placeholder="e.g. $100 pro-shop credit"
                    maxLength={80}
                    value={p.description}
                    onChange={(e) =>
                      setPrizes((all) => all.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))
                    }
                  />
                  <input
                    className="field-input w-24 py-2"
                    placeholder="Value"
                    maxLength={40}
                    value={p.value}
                    onChange={(e) =>
                      setPrizes((all) => all.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
                    }
                  />
                  {prizes.length > 1 && (
                    <button
                      type="button"
                      className="text-tournament"
                      onClick={() =>
                        setPrizes((all) => all.filter((_, j) => j !== i).map((x, j) => ({ ...x, place: j + 1 })))
                      }
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {isSkins && !free && <p className="text-sm text-ink-soft">{gameRules(format)} There are no places to set.</p>}

        {/* Payout editor — a cash purse only exists when there's an entry fee */}
        {!free && !isSkins && (
        <div>
          <SectionHeader
            right={
              <button
                type="button"
                className="text-xs text-tournament underline"
                onClick={() =>
                  setRows((r) => [
                    ...r,
                    { division: 'gross', place: r.length + 1, sharePercent: 0 },
                  ])
                }
              >
                + Row
              </button>
            }
          >
            Payout table
          </SectionHeader>

          <div className="space-y-2">
            {rows.map((row, i) => (row.division === 'net' && !hasNet) ? null : (
              <div key={i} className="flex items-center gap-2">
                {hasNet && <select
                  className="field-input py-2"
                  value={row.division}
                  onChange={(e) => setRow(i, { division: e.target.value as Division })}
                >
                  <option value="gross">Lowest score</option>
                  <option value="net">After strokes</option>
                </select>}
                <input
                  type="number"
                  className="field-input tnum w-20 py-2"
                  value={row.place}
                  onChange={(e) => setRow(i, { place: Number(e.target.value) })}
                />
                <div className="flex flex-1 items-center gap-1">
                  <input
                    type="number"
                    className="field-input tnum py-2"
                    value={row.sharePercent}
                    onChange={(e) => setRow(i, { sharePercent: Number(e.target.value) })}
                  />
                  <span className="text-ink-faint">%</span>
                </div>
                <button
                  type="button"
                  className="text-tournament"
                  onClick={() => setRows((r) => r.filter((_, idx) => idx !== i))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <div className="mt-3">
            <PayoutGrid rows={payRows} poolCents={free ? undefined : item.prizeCents * maxEntries} />
          </div>

          {tooFewPlaces && (
            <p className="mt-1 rounded-sm border border-stale/40 bg-stale/10 p-2 text-xs text-stale">
              At least two places should be paid. Add another payout row.
            </p>
          )}
        </div>
        )}

        {error && <p className="text-sm text-error">{error}</p>}

        <div className="flex gap-3">
          <Button variant="ghost" className="flex-1" onClick={() => nav('/organizer')}>
            Cancel
          </Button>
          <Button variant="primary" className="flex-1" disabled={!valid || busy} onClick={submit}>
            {busy ? 'Creating…' : 'Create & publish'}
          </Button>
        </div>
        {profile && profile.role !== 'organizer' && profile.role !== 'admin' && (
          <p className="text-xs text-tournament">
            Only organizers can create tournaments. The server will reject this.
          </p>
        )}
      </div>
    </div>
  );
}
