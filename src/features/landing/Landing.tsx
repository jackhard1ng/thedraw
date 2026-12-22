/**
 * The landing page — what a cold QR scan opens (dropped at a range, a muni
 * counter, a course parking lot). Pitched at a competitive golfer without a
 * regular group: find a match near your handicap, team up for a scramble, or
 * run a small event — you book your own tee time, the app connects the players
 * and handles the pot. The sold-out-league pain is the door-opener, not a claim
 * that we reserve slots. The live board renders as proof of life (roundPosts
 * are world-readable for precisely this reason).
 *
 * `?src=coursename` on the QR URL is stored and attached to the user doc at
 * onboarding, so every flyer drop is measurable.
 */
import { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { db, DEFAULT_MARKET_ID, firebaseConfigured } from '@/lib/firebase';
import { Card, Num, Rule } from '@/components/ui';
import { Mark } from '@/components/Mark';
import { SignIn } from '@/features/auth/SignIn';
import { LegalFooter } from '@/features/legal';
import { formatTeeTime } from '@/lib/format';
import type { RoundPost } from '@/types/models';

export const REFERRAL_KEY = 'thedraw.src';

function LiveBoardTeaser() {
  const [posts, setPosts] = useState<(RoundPost & { id: string })[] | null>(null);
  useEffect(() => {
    if (!firebaseConfigured) {
      setPosts([]);
      return;
    }
    const q = query(
      collection(db, 'roundPosts'),
      where('marketId', '==', DEFAULT_MARKET_ID),
      where('status', 'in', ['open', 'full']),
      orderBy('booking', 'asc'), // "booked" sorts first — decisions above projects
      orderBy('createdAt', 'desc'),
      limit(3),
    );
    return onSnapshot(
      q,
      (snap) => setPosts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as RoundPost) }))),
      () => setPosts([]),
    );
  }, []);

  if (!posts || posts.length === 0) return null;
  return (
    <Card className="p-4 text-left">
      <p className="mb-2 font-display text-lg font-semibold text-ink">
        On the board right now
      </p>
      <div className="divide-y divide-rule">
        {posts.map((p) => (
          <div key={p.id} className="flex items-center justify-between py-2 text-sm">
            <span className="min-w-0 truncate text-ink">
              {p.title ||
                (p.timing.mode === 'fixed'
                  ? formatTeeTime(p.timing.fixedTime)
                  : `Flexible: ${p.timing.flexibleDays?.map((d) => d[0].toUpperCase() + d.slice(1)).join(', ') ?? ''}`)}
            </span>
            <span className="ml-3 shrink-0 text-xs text-ink-faint">
              <Num>{p.slotsTotal - p.slotsFilled}</Num> open
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}

export function Landing() {
  const [showSignIn, setShowSignIn] = useState(false);

  // Capture flyer attribution (?src=ironhorse) before anything else.
  useEffect(() => {
    const src = new URLSearchParams(window.location.search).get('src');
    if (src) localStorage.setItem(REFERRAL_KEY, src.slice(0, 40));
  }, []);

  if (showSignIn) return <SignIn />;

  return (
    <div className="min-h-dvh">
      <header className="bg-tournament px-6 pb-12 pt-10 text-white">
        <div className="mx-auto max-w-xl">
          <div className="flex items-center gap-3">
            <Mark className="h-11 w-11" onBlue />
            <span className="font-display text-2xl font-semibold">The Draw</span>
          </div>
          <h1 className="mt-10 text-5xl leading-none text-white sm:text-6xl">
            Find a golf match in Kansas City
          </h1>
          <p className="mt-5 text-lg">
            Play people near your handicap. Post a round, join a match or enter a
            tournament, then book your own tee time.
          </p>
          <button
            className="btn mt-7 w-full bg-white text-lg text-tournament hover:bg-paper-sunken sm:w-auto sm:px-10"
            onClick={() => setShowSignIn(true)}
          >
            Join for free
          </button>
          <button
            className="mt-4 block text-sm underline underline-offset-4"
            onClick={() => setShowSignIn(true)}
          >
            I already have an account
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[39rem] px-6 py-10">
        <LiveBoardTeaser />

        <div className="mt-10 space-y-8">
          {[
            ['Play someone at your level', 'Handicap strokes even it out, so a 5 and a 20 can have a real match. Come alone or bring a partner.'],
            ['Pick the course', 'Play any public course you like and book the tee time yourself. Green fees go straight to the course.'],
            ['Get paid when you win', 'For paid matches, each stake is held on the player’s card and charged once the match is set. The winner gets the pot minus our fee. If the match doesn’t fill, nobody is charged.'],
          ].map(([h, b]) => (
            <section key={h}>
              <h2 className="text-2xl">{h}</h2>
              <p className="mt-1 text-ink-soft">{b}</p>
            </section>
          ))}
        </div>

        <Rule className="my-8" />
        <p className="text-sm text-ink-soft">
          Free to join. You must be 18 or older and use your real name.
        </p>
        <div className="mt-4">
          <LegalFooter />
        </div>
      </main>
    </div>
  );
}
