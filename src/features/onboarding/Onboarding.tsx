/**
 * Onboarding — creates the user's `users` document (spec §4).
 *
 * Real names, no usernames. 18+ age gate (§7.9). Handicap is entered with its
 * source, which drives the verification badge; a self-declared index is allowed
 * to start but shows gray. Organizer verification (GHIN/third-party) happens
 * later via a Cloud Function — a client can only ever set source: "self".
 */
import { useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, DEFAULT_MARKET_ID } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { Button, Field, SectionHeader } from '@/components/ui';
import { estimateIndex, formatIndex, parseIndex } from '@/lib/handicap';
import { saveRoughHandicap } from '@/lib/callable';
import { forgetLines, RoughHandicap } from '@/features/handicap/RoughHandicap';
import { PhotoPicker } from '@/features/photos/PhotoPicker';
import { savePhoto } from '@/features/photos/photos';
import type { RoughRound } from '@/lib/roughHandicap';
import type { HandicapSource } from '@/types/models';

/** "816-555-0123" → "+18165550123"; already-E.164 input passes through. */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  if (!digits) return '';
  if (digits.startsWith('+')) return digits;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `+${digits}`;
}

export function Onboarding() {
  const { fbUser } = useAuth();
  const [displayName, setDisplayName] = useState('');
  const [age, setAge] = useState('');
  const [showAge, setShowAge] = useState(true);
  const [photo, setPhoto] = useState<string | null>(null);
  const [gender, setGender] = useState<'M' | 'F' | 'other' | null>(null);
  const [index, setIndex] = useState('');
  const [phone, setPhone] = useState('');
  const [usual, setUsual] = useState<string | null>(null); // open when they have no handicap
  const [scores, setScores] = useState(() => !!localStorage.getItem('thedraw.roughRounds')); // they started the calculator as a visitor
  const [rough, setRough] = useState<{ index: string; rounds: RoughRound[] } | null>(null);
  const [source, setSource] = useState<HandicapSource>('self');
  const [ghinNumber, setGhinNumber] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ageNum = Number(age);
  const indexNum = parseIndex(index); // "+1.2" → -1.2 (plus handicaps)
  const valid =
    displayName.trim().length >= 2 &&
    Number.isInteger(ageNum) &&
    ageNum >= 18 &&
    ageNum <= 110 &&
    Number.isFinite(indexNum) &&
    indexNum >= -10 &&
    indexNum <= 54;

  async function submit() {
    if (!fbUser || !valid) return;
    setBusy(true);
    setError(null);
    try {
      // PII (phone) goes to the owner-only private subdoc — the users doc is
      // readable by every signed-in member and must stay contact-free.
      await setDoc(doc(db, 'users', fbUser.uid), {
        marketId: DEFAULT_MARKET_ID,
        displayName: displayName.trim(),
        photoUrl: fbUser.photoURL ?? null,
        // Only the 18+ FACT is public (the gate needs a boolean); the exact age
        // goes to the owner-only private subdoc, not readable by other members.
        isAdult: ageNum >= 18,
        shownAge: showAge ? { years: ageNum, at: serverTimestamp() } : null,
        // Drives tee suggestions on the pre-match card (forward tees), nothing else.
        gender: gender ?? 'other',
        handicap: {
          index: indexNum,
          // A client may only ever self-declare; a green/yellow badge is granted
          // by an organizer through a Cloud Function, enforced in firestore.rules.
          source,
          ghinNumber: source === 'ghin' ? ghinNumber.trim() || null : null,
          sourceUrl: source === 'thirdParty' ? sourceUrl.trim() || null : null,
          verifiedAt: null,
          verifiedBy: null,
        },
        role: 'member',
        organizerMarkets: [],
        canCreatePaidEvents: false,
        createdAt: serverTimestamp(),
        status: 'active',
        // Flyer/QR attribution captured on the landing page (?src=...), so
        // every league drop is measurable.
        referralSource: localStorage.getItem('thedraw.src') ?? null,
      });
      // Their scores back up the number, if they didn't type over it.
      if (scores && rough && rough.index === index && source === 'self') {
        saveRoughHandicap({ rounds: rough.rounds }).then(forgetLines, () => undefined);
      }
      // They can add it again from the Me page, so a failed photo never blocks joining.
      if (photo) savePhoto(fbUser.uid, photo).catch(() => undefined);
      const phoneE164 = fbUser.phoneNumber ?? normalizePhone(phone);
      await setDoc(
        doc(db, 'users', fbUser.uid, 'private', 'data'),
        { age: ageNum, ...(phoneE164 ? { phone: phoneE164 } : {}) },
        { merge: true },
      );
      // AuthContext's snapshot listener will pick up the new profile.
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sheet px-6 py-8">
      <SectionHeader>Set up your profile</SectionHeader>
      <p className="mb-6 text-sm text-ink-soft">
        This is what people see before they play with you.
      </p>

      <div className="space-y-5">
        <div className="flex items-center gap-4">
          {photo ? (
            <img src={photo} alt="Your photo" className="h-24 w-24 shrink-0 border-2 border-ink object-cover" />
          ) : (
            <span aria-hidden className="h-24 w-24 shrink-0 border-[3px] border-dashed border-ink bg-white" />
          )}
          <div>
            <PhotoPicker label={photo ? 'Pick another photo' : 'Add a photo'} onPick={setPhoto} />
            <p className="mt-2 text-sm text-ink-soft">Optional. It helps people find you on the first tee.</p>
          </div>
        </div>
        <Field label="Name" hint="Real name, no usernames.">
          <input
            className="field-input"
            autoComplete="name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </Field>

        <div className="grid grid-cols-2 items-end gap-4">
          <Field label="Age" hint="18+ to play.">
            <input
              className="field-input tnum"
              inputMode="numeric"
              value={age}
              onChange={(e) => setAge(e.target.value)}
            />
          </Field>
          <label className="flex min-h-12 items-center gap-3 pb-6 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-tournament" checked={showAge} onChange={(e) => setShowAge(e.target.checked)} />
          Show my age on my profile
        </label>
        </div>

        <Field label="Gender (optional)" hint="We use it to suggest tees." group>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['M', 'Man'],
                ['F', 'Woman'],
                ['other', 'Other'],
              ] as ['M' | 'F' | 'other', string][]
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setGender(val)}
                className={`btn ${
                  gender === val
                    ? 'bg-ink text-paper'
                    : 'border border-rule-strong text-ink-soft'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </Field>

        <Field label="Handicap index" hint="Plus handicap? Type it with a + (e.g. +1.2).">
          <input
            className="field-input tnum"
            // text (not decimal) so the + and − keys are available on mobile
            type="text"
            inputMode="text"
            placeholder="12.4"
            value={index}
            onChange={(e) => setIndex(e.target.value)}
          />
        </Field>

        {scores ? (
          <div>
            <p className="mb-2 text-sm text-ink-soft">
              Put in what you shot in your last five 18-hole rounds. We work out an estimate and put it in the box above. It isn't an official handicap, so it never counts for strokes in a paid game.
            </p>
            <RoughHandicap
              onChange={(i, rounds) => {
                if (i === null) return setRough(null);
                setRough({ index: formatIndex(i), rounds });
                setIndex(formatIndex(i));
                setSource('self');
              }}
            />
            <button
              type="button"
              className="mt-3 text-sm text-tournament underline underline-offset-2"
              onClick={() => {
                setScores(false);
                setUsual('');
              }}
            >
              I don't remember my scores
            </button>
          </div>
        ) : usual === null ? (
          <button
            type="button"
            className="-mt-2 block text-sm text-tournament underline underline-offset-2"
            onClick={() => setScores(true)}
          >
            No handicap? Work one out from your last five scores
          </button>
        ) : (
          <div>
          <Field
            label="What do you usually shoot for 18 holes?"
            hint="We'll start you with an estimate from this. You can change it any time on the Me page."
          >
            <input
              className="field-input tnum"
              inputMode="numeric"
              placeholder="95"
              value={usual}
              onChange={(e) => {
                setUsual(e.target.value);
                const score = Number(e.target.value);
                if (score >= 60 && score <= 200) {
                  setIndex(formatIndex(estimateIndex(score)));
                  setSource('self');
                }
              }}
            />
          </Field>
          <button
            type="button"
            className="mt-2 text-sm text-tournament underline underline-offset-2"
            onClick={() => setScores(true)}
          >
            Use my last five scores instead
          </button>
          </div>
        )}

        <Field label="Where's your handicap from?" hint="Other players see this." group>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['ghin', 'GHIN'],
                ['thirdParty', 'Another app'],
                ['self', 'My estimate'],
              ] as [HandicapSource, string][]
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setSource(val)}
                className={`btn ${
                  source === val
                    ? 'bg-ink text-paper'
                    : 'border border-rule-strong text-ink-soft'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </Field>

        {source === 'ghin' && (
          <Field label="GHIN number" hint="An organizer checks it to verify you. You can add it later.">
            <input
              className="field-input tnum"
              value={ghinNumber}
              onChange={(e) => setGhinNumber(e.target.value)}
            />
          </Field>
        )}
        {source === 'thirdParty' && (
          <Field label="Link to your record" hint="18Birdies, Golfshot, TheGrint. A screenshot link works too.">
            <input
              className="field-input"
              inputMode="url"
              placeholder="https://…"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
            />
          </Field>
        )}

        {!fbUser?.phoneNumber && (
          <Field
            label="Mobile number (recommended)"
            hint="We text you about tee times and match deadlines. Without it, you only see them in the app."
          >
            <input
              className="field-input tnum"
              inputMode="tel"
              autoComplete="tel"
              placeholder="816-555-0123"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </Field>
        )}

        {error && <p className="text-sm text-error">{error}</p>}

        <Button variant="primary" className="w-full" disabled={!valid || busy} onClick={submit}>
          {busy ? 'Saving…' : 'Create my profile'}
        </Button>
      </div>
    </div>
  );
}
