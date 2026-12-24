/**
 * Organizer verification + rulings panel. Four authoritative actions, each a
 * callable: verify a handicap source, set a Tour Index (never blended with
 * the claimed index), rule a disputed or unreported match (or void it and
 * refund both players when it never happened), and restrict/ban an account.
 * Disputed matches are listed by fanning out over the market's tournaments,
 * since `matches` carry no marketId.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Field, Num, SectionHeader } from '@/components/ui';
import {
  verifyHandicap,
  adjustTourIndex,
  resolveDispute,
  resolveScoreDispute,
  restrictUser,
  voidUnplayedMatch,
} from '@/lib/callable';
import {
  entryDisplay,
  useTournaments,
  useTournamentEntries,
  useUsers,
} from '@/features/tournaments/useTournaments';
import { isHoleGame } from '@/lib/holegames';
import type { HandicapSource, Match, UserStatus } from '@/types/models';

function ActionResult({ msg }: { msg: string | null }) {
  if (!msg) return null;
  return <p className="mt-2 text-sm text-pine">{msg}</p>;
}

interface VReq {
  id: string;
  userId: string;
  displayName: string;
  ghinNumber: string | null;
  sourceUrl: string | null;
}

/** Members' open verification requests — one tap verifies and closes them. */
function VerificationQueue({ marketId }: { marketId: string }) {
  const [reqs, setReqs] = useState<VReq[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const q = query(
      collection(db, 'verificationRequests'),
      where('marketId', '==', marketId),
      where('status', '==', 'open'),
    );
    return onSnapshot(
      q,
      (snap) => setReqs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<VReq, 'id'>) }))),
      () => setReqs([]),
    );
  }, [marketId]);

  if (!reqs || reqs.length === 0) return null;
  return (
    <div className="mb-8">
      <SectionHeader>
        Verification requests <Num className="text-tournament">{reqs.length}</Num>
      </SectionHeader>
      <div className="space-y-2">
        {reqs.map((r) => (
          <Card key={r.id} className="flex items-center justify-between p-3 text-sm">
            <div className="min-w-0">
              <p className="truncate text-ink">{r.displayName}</p>
              <p className="text-xs text-ink-faint">
                {r.ghinNumber
                  ? `GHIN ${r.ghinNumber}`
                  : r.sourceUrl
                    ? r.sourceUrl
                    : 'No record attached, self-declared'}
              </p>
            </div>
            <Button
              variant="primary"
              className="shrink-0 px-3 py-1.5 text-xs"
              disabled={busyId === r.id}
              onClick={async () => {
                setBusyId(r.id);
                setErr(null);
                try {
                  await verifyHandicap({
                    userId: r.userId,
                    source: r.ghinNumber ? 'ghin' : r.sourceUrl ? 'thirdParty' : 'self',
                  });
                } catch (e) {
                  setErr((e as Error).message);
                } finally {
                  setBusyId(null);
                }
              }}
            >
              {busyId === r.id ? '…' : 'Verify'}
            </Button>
          </Card>
        ))}
      </div>
      {err && <p className="mt-2 text-sm text-error">{err}</p>}
    </div>
  );
}

function DisputeCard({
  matchId,
  tournamentId,
  entryIds,
  unreported,
  noShowBy,
}: {
  matchId: string;
  tournamentId: string;
  entryIds: string[];
  unreported: boolean;
  /** The side that says the other never came. */
  noShowBy: string | null;
}) {
  const entries = useTournamentEntries(tournamentId);
  const two = (entries ?? []).filter((e) => entryIds.includes(e.id));
  const users = useUsers(two.flatMap((e) => e.userIds));
  const [winner, setWinner] = useState('');
  const [margin, setMargin] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  return (
    <Card className="p-3">
      <p className="text-xs text-ink-faint">
        Match {matchId.slice(0, 8)} ·{' '}
        {noShowBy
          ? `${two.find((e) => e.id === noShowBy) ? entryDisplay(two.find((e) => e.id === noShowBy)!, users).name : 'One side'} says the other didn't show up, and they disagree`
          : unreported
            ? 'No result, or no shared time, after 3 days'
            : 'Result disputed'}
      </p>
      <div className="mt-2 grid grid-cols-2 gap-2">
        {two.map((e) => (
          <button
            key={e.id}
            type="button"
            onClick={() => setWinner(e.id)}
            className={`btn ${winner === e.id ? 'bg-tournament text-white' : 'border border-rule-strong text-ink'}`}
          >
            {entryDisplay(e, users).name}
          </button>
        ))}
      </div>
      {(!noShowBy || winner !== noShowBy) && (
        <input
          className="field-input tnum mt-2"
          placeholder='Margin, e.g. "2&1"'
          value={margin}
          onChange={(e) => setMargin(e.target.value)}
        />
      )}
      <Button
        variant="primary"
        className="mt-2 w-full"
        disabled={busy || !winner || (!margin && winner !== noShowBy)}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await resolveDispute({ matchId, winnerEntryId: winner, margin: margin.trim() });
            setDone('Ruling recorded.');
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        Rule this match
      </Button>
      <Button
        variant="ghost"
        className="mt-2 w-full"
        disabled={busy}
        onClick={async () => {
          if (
            !window.confirm(
              "Refund both sides? Use this when it was never played, or when you can't tell who's right. Stakes and fees go back in full and nothing goes on either record.",
            )
          )
            return;
          setBusy(true);
          setErr(null);
          try {
            await voidUnplayedMatch({ matchId });
            setDone('Refunded both sides.');
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        Refund both sides
      </Button>
      <ActionResult msg={done} />
      {err && <p className="mt-2 text-sm text-error">{err}</p>}
    </Card>
  );
}

export function VerifyHandicapPanel() {
  const nav = useNavigate();
  const { profile } = useAuth();
  const marketId = profile?.marketId ?? 'kc';
  const tournaments = useTournaments(marketId);

  // Verify handicap
  const [vUser, setVUser] = useState('');
  const [vSource, setVSource] = useState<HandicapSource>('ghin');
  const [vNote, setVNote] = useState('');
  const [vBusy, setVBusy] = useState(false);
  const [vMsg, setVMsg] = useState<string | null>(null);

  // Adjust Tour Index
  const [tUser, setTUser] = useState('');
  const [tIndex, setTIndex] = useState('');
  const [tNote, setTNote] = useState('');
  const [tBusy, setTBusy] = useState(false);
  const [tMsg, setTMsg] = useState<string | null>(null);

  // Restrict / ban
  const [rUser, setRUser] = useState('');
  const [rStatus, setRStatus] = useState<UserStatus>('restricted');
  const [rBusy, setRBusy] = useState(false);
  const [rMsg, setRMsg] = useState<string | null>(null);

  // Disputed matches
  const [disputes, setDisputes] = useState<
    { id: string; tournamentId: string; entryIds: string[]; unreported: boolean; noShowBy: string | null }[] | null
  >(null);
  const tKey = (tournaments ?? []).map((t) => t.id).sort().join(',');
  useEffect(() => {
    const idList = tKey ? tKey.split(',') : [];
    if (idList.length === 0) {
      setDisputes([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const out: { id: string; tournamentId: string; entryIds: string[]; unreported: boolean; noShowBy: string | null }[] = [];
      for (let i = 0; i < idList.length; i += 30) {
        const snap = await getDocs(
          query(collection(db, 'matches'), where('tournamentId', 'in', idList.slice(i, i + 30))),
        );
        snap.docs.forEach((d) => {
          const m = d.data() as Match & { unreported?: boolean };
          const settled = ['complete', 'forfeited', 'voided'].includes(m.status);
          if ((m.result?.disputed || m.unreported) && !settled) {
            out.push({
              id: d.id,
              tournamentId: m.tournamentId,
              entryIds: [...m.entryIds],
              unreported: !m.result?.disputed && !!m.unreported,
              noShowBy: m.result?.noShow ? m.result.submittedBy : null,
            });
          }
        });
      }
      if (!cancelled) setDisputes(out);
    })().catch(() => {
      if (!cancelled) setDisputes([]);
    });
    return () => {
      cancelled = true;
    };
  }, [tKey]);

  return (
    <div className="mx-auto max-w-sheet px-4 py-6">
      <button onClick={() => nav('/organizer')} className="btn-quiet mb-4 px-0">
        ← Organizer
      </button>

      <VerificationQueue marketId={marketId} />

      <SectionHeader>Verify handicap</SectionHeader>
      <div className="space-y-3">
        <Field label="User ID">
          <input className="field-input tnum" value={vUser} onChange={(e) => setVUser(e.target.value.trim())} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Source">
            <select className="field-input" value={vSource} onChange={(e) => setVSource(e.target.value as HandicapSource)}>
              <option value="ghin">GHIN</option>
              <option value="thirdParty">Third party</option>
              <option value="self">Self</option>
            </select>
          </Field>
          <Field label="Note">
            <input className="field-input" value={vNote} onChange={(e) => setVNote(e.target.value)} />
          </Field>
        </div>
        <Button
          variant="primary"
          className="w-full"
          disabled={vBusy || !vUser}
          onClick={async () => {
            setVBusy(true);
            setVMsg(null);
            try {
              await verifyHandicap({ userId: vUser, source: vSource, note: vNote || undefined });
              setVMsg('Handicap verified.');
            } catch (e) {
              setVMsg((e as Error).message);
            } finally {
              setVBusy(false);
            }
          }}
        >
          Verify
        </Button>
        <ActionResult msg={vMsg} />
      </div>

      <div className="mt-8">
        <SectionHeader>Adjust Tour Index</SectionHeader>
        <p className="mb-2 text-xs text-ink-faint">
          A committee number shown alongside, never blended with, the claimed index.
        </p>
        <div className="space-y-3">
          <Field label="User ID">
            <input className="field-input tnum" value={tUser} onChange={(e) => setTUser(e.target.value.trim())} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Tour Index">
              <input type="number" step="0.1" className="field-input tnum" value={tIndex} onChange={(e) => setTIndex(e.target.value)} />
            </Field>
            <Field label="Note (required)">
              <input className="field-input" value={tNote} onChange={(e) => setTNote(e.target.value)} />
            </Field>
          </div>
          <Button
            variant="primary"
            className="w-full"
            disabled={tBusy || !tUser || tIndex === '' || !tNote.trim()}
            onClick={async () => {
              setTBusy(true);
              setTMsg(null);
              try {
                await adjustTourIndex({ userId: tUser, tourIndex: Number(tIndex), note: tNote.trim() });
                setTMsg('Tour Index set.');
              } catch (e) {
                setTMsg((e as Error).message);
              } finally {
                setTBusy(false);
              }
            }}
          >
            Set Tour Index
          </Button>
          <ActionResult msg={tMsg} />
        </div>
      </div>

      <div className="mt-8">
        <SectionHeader>Restrict / ban</SectionHeader>
        <div className="space-y-3">
          <Field label="User ID">
            <input className="field-input tnum" value={rUser} onChange={(e) => setRUser(e.target.value.trim())} />
          </Field>
          <Field label="Status">
            <select className="field-input" value={rStatus} onChange={(e) => setRStatus(e.target.value as UserStatus)}>
              <option value="active">Active (reinstate)</option>
              <option value="restricted">Restricted (free events only)</option>
              <option value="banned">Banned</option>
            </select>
          </Field>
          <Button
            variant="ghost"
            className="w-full"
            disabled={rBusy || !rUser}
            onClick={async () => {
              setRBusy(true);
              setRMsg(null);
              try {
                await restrictUser({ userId: rUser, status: rStatus });
                setRMsg(`Account set to ${rStatus}.`);
              } catch (e) {
                setRMsg((e as Error).message);
              } finally {
                setRBusy(false);
              }
            }}
          >
            Apply status
          </Button>
          <ActionResult msg={rMsg} />
        </div>
      </div>

      <div className="mt-8">
        <SectionHeader>
          Disputed &amp; unreported matches{' '}
          {disputes && <Num className="text-tournament">{disputes.length}</Num>}
        </SectionHeader>
        {disputes === null ? (
          <p className="text-sm text-ink-faint">Loading…</p>
        ) : disputes.length === 0 ? (
          <p className="text-sm text-ink-faint">No disputes to rule.</p>
        ) : (
          <div className="space-y-3">
            {disputes.map((d) => (
              <DisputeCard
                key={d.id}
                matchId={d.id}
                tournamentId={d.tournamentId}
                entryIds={d.entryIds}
                unreported={d.unreported}
                noShowBy={d.noShowBy}
              />
            ))}
          </div>
        )}
      </div>

      <ScoreDisputeQueue marketId={marketId} />
    </div>
  );
}

function ScoreDisputeQueue({ marketId }: { marketId: string }) {
  const [rows, setRows] = useState<
    { reportId: string; scorecardId: string; reason: string; context: string | null }[] | null
  >(null);
  useEffect(() => {
    const q = query(
      collection(db, 'reports'),
      where('marketId', '==', marketId),
      where('targetType', '==', 'scorecard'),
      where('status', '==', 'open'),
    );
    return onSnapshot(
      q,
      (snap) =>
        setRows(
          snap.docs.map((d) => {
            const r = d.data() as { targetId: string; reason: string; context: string | null };
            return { reportId: d.id, scorecardId: r.targetId, reason: r.reason, context: r.context ?? null };
          }),
        ),
      () => setRows([]),
    );
  }, [marketId]);
  return (
    <div className="mt-8">
      <SectionHeader>
        Disputed scorecards {rows && <Num className="text-tournament">{rows.length}</Num>}
      </SectionHeader>
      {rows === null ? (
        <p className="text-sm text-ink-faint">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink-faint">No scorecard disputes to rule.</p>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <ScoreDisputeCard key={r.reportId} scorecardId={r.scorecardId} reason={r.reason} context={r.context} />
          ))}
        </div>
      )}
    </div>
  );
}

function ScoreDisputeCard({
  scorecardId,
  reason,
  context,
}: {
  scorecardId: string;
  reason: string;
  context: string | null;
}) {
  const [gross, setGross] = useState('');
  const [card, setCard] = useState<{ holes: number[] | null; noShow?: boolean; tournamentId: string } | null>(null);
  const [holes, setHoles] = useState<string[] | null>(null);
  const [byHole, setByHole] = useState(false);
  useEffect(() => {
    let gone = false;
    void (async () => {
      const c = (await getDoc(doc(db, 'scorecards', scorecardId))).data() as NonNullable<typeof card> | undefined;
      if (!c) return;
      const t = (await getDoc(doc(db, 'tournaments', c.tournamentId))).data() as { formatId: string } | undefined;
      const f = t ? ((await getDoc(doc(db, 'formats', t.formatId))).data() as { scoring: string; holes?: number } | undefined) : undefined;
      if (gone) return;
      setCard(c);
      if (f && isHoleGame(f.scoring)) {
        setByHole(true);
        setHoles(Array.from({ length: f.holes ?? 18 }, (_, i) => (c.holes?.[i] ? String(c.holes[i]) : '')));
      }
    })().catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [scorecardId]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  if (done) return null;
  async function rule(ruling: { gross?: number; holes?: number[]; noShow?: boolean }) {
    setBusy(true);
    setMsg(null);
    try {
      await resolveScoreDispute({ scorecardId, ...ruling });
      setDone(true);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="p-4">
      <p className="text-sm text-ink">{reason}</p>
      {context && <p className="mt-1 text-xs text-ink-faint">{context}</p>}
      {byHole && holes ? (
        <div className="mt-3">
          <p className="mb-2 text-sm text-ink-soft">
            This game is decided hole by hole, so fix the holes. Leave one blank if they picked up.
          </p>
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-9">
            {holes.map((h, i) => (
              <label key={i} className="text-center text-xs text-ink-soft">
                {i + 1}
                <input
                  className="field-input tnum mt-1 px-1 text-center"
                  inputMode="numeric"
                  value={h}
                  onChange={(e) => setHoles(holes.map((x, j) => (j === i ? e.target.value : x)))}
                />
              </label>
            ))}
          </div>
        </div>
      ) : (
        <Field label="Ruled gross">
          <input className="field-input tnum w-24" inputMode="numeric" value={gross} onChange={(e) => setGross(e.target.value)} />
        </Field>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={busy || !card || (byHole ? !holes?.some(Boolean) : !gross.trim())}
          onClick={() => rule(byHole ? { holes: holes!.map(Number) } : { gross: Number(gross) })}
        >
          {busy ? 'Ruling…' : card?.noShow ? 'They were there, use this score' : 'Rule card'}
        </Button>
        {card?.noShow && (
          <Button variant="ghost" disabled={busy} onClick={() => rule({ noShow: true })}>
            They didn't show up
          </Button>
        )}
      </div>
      {msg && <p className="mt-2 text-sm text-tournament">{msg}</p>}
    </Card>
  );
}
