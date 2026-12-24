/**
 * The landing page — what a cold QR scan opens (dropped at a range, a muni
 * counter, a course parking lot). Pitched at a competitive golfer without a
 * regular group: find a match near your handicap, team up for a scramble, or
 * run a small event — you book your own tee time, the app connects the players
 * and handles the pot. The sold-out-league pain is the door-opener, not a claim
 * that we reserve slots. The real board sits right under the header, so a
 * visitor can look around before making an account.
 *
 * `?src=coursename` on the QR URL is stored and attached to the user doc at
 * onboarding, so every flyer drop is measurable.
 */
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { firebaseConfigured } from '@/lib/firebase';
import { rememberPage } from '@/lib/returnTo';
import { Rule } from '@/components/ui';
import { BottomNav, TopNav } from '@/components/BottomNav';
import { Mark } from '@/components/Mark';
import { BoardPage } from '@/features/board/BoardPage';
import { LegalFooter } from '@/features/legal';

export const REFERRAL_KEY = 'thedraw.src';

export function Landing() {
  const nav = useNavigate();

  // Capture flyer attribution (?src=ironhorse) before anything else.
  useEffect(() => {
    const src = new URLSearchParams(window.location.search).get('src');
    if (src) localStorage.setItem(REFERRAL_KEY, src.slice(0, 40));
  }, []);

  function join() {
    rememberPage('/');
    nav('/join');
  }

  return (
    <div className="min-h-dvh pb-16">
      <header className="bg-tournament px-6 pb-12 pt-10 text-white">
        <div className="mx-auto max-w-xl">
          <div className="flex items-center gap-3">
            <Mark className="h-11 w-11" />
            <span className="font-display text-2xl font-semibold">The Draw</span>
            <div className="ml-auto">
              <TopNav />
            </div>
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
            onClick={join}
          >
            Join for free
          </button>
          <button
            className="mt-4 block text-sm underline underline-offset-4"
            onClick={join}
          >
            I already have an account
          </button>
        </div>
      </header>

      {firebaseConfigured && <BoardPage />}

      <main className="mx-auto max-w-[39rem] px-6 pb-28 pt-6">
        <div className="space-y-8">
          {[
            ['Play someone at your level', 'Handicap strokes even it out, so a 5 and a 20 can have a real match. Playing for money with strokes takes a verified GHIN handicap. Come alone or bring a partner.'],
            ['Pick the course', 'Play any public course you like and book the tee time yourself. Everyone pays for their own tee time, at the course.'],
            ['Agree on the score', 'One side reports the result and the other confirms it. If the loser reports it, it’s final right away. If someone doesn’t answer within a day, it’s final too. A dispute holds the money until an organizer decides.'],
            ['Get paid when you win', 'For paid matches, each stake is held on the player’s card and charged once the match is set. The winner gets the whole pot. Our fee is added on top and shown before you join. If the match doesn’t fill, nobody is charged.'],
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
      <BottomNav />
    </div>
  );
}
