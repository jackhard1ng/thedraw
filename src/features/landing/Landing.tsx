/**
 * The landing page — what a cold QR scan opens (dropped at a range, a muni
 * counter, a course parking lot). Pitched at a competitive golfer without a
 * regular group: find a match near your handicap, team up for a scramble, or
 * run a small event — you book your own tee time, the app connects the players
 * and handles the pot. The sold-out-league pain is the door-opener, not a claim
 * that we reserve slots. The next real round with a spot open is the first thing
 * on it, and the real board sits right under the header, so a visitor can look
 * around before making an account.
 *
 * `?src=coursename` on the QR URL is stored and attached to the user doc at
 * onboarding, so every flyer drop is measurable.
 */
import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { firebaseConfigured } from '@/lib/firebase';
import { rememberPage } from '@/lib/returnTo';
import { BottomNav, TopNav } from '@/components/BottomNav';
import { Mark } from '@/components/Mark';
import { BoardPage } from '@/features/board/BoardPage';
import { NextMatch } from './NextMatch';
import { StrokesDemo } from './StrokesDemo';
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
    <div className="min-h-dvh bg-sky pb-16 md:pb-0">
      <header className="bg-sky">
        <div className="mx-auto max-w-wide px-4 pb-12 pt-5 sm:pb-20">
          <div className="flex items-center gap-3">
            <Mark className="h-10 w-10" />
            <span className="font-display text-2xl font-extrabold">The Draw</span>
            <div className="ml-auto">
              <TopNav />
            </div>
          </div>
          <div className="mt-9 flex flex-col gap-x-14 gap-y-6 lg:mt-14 lg:flex-row lg:items-end">
            <h1 className="max-w-[10.5em] text-[clamp(2.7rem,6vw,4.55rem)] font-black leading-[0.98] tracking-[-0.025em] lg:flex-1">
              Find a golf match in Kansas City
            </h1>
            <div className="lg:w-72">
              <p className="text-lg leading-snug [text-wrap:pretty]">
                Play people near your handicap. Take an open spot, or post your own round and let someone take it.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3">
                <button className="btn-primary px-7 text-lg" onClick={join}>
                  Join for free
                </button>
                <button className="min-h-11 font-bold underline underline-offset-4" onClick={join}>
                  Log in
                </button>
              </div>
            </div>
          </div>
          {firebaseConfigured && (
            <div className="mt-11 lg:mt-16">
              <NextMatch />
            </div>
          )}
        </div>
      </header>

      {firebaseConfigured && (
        <div className="bg-paper">
          <BoardPage />
        </div>
      )}

      <StrokesDemo />

      <section className="bg-ink text-white">
        <div className="mx-auto grid max-w-wide gap-x-16 gap-y-10 px-4 py-14 sm:py-20 md:grid-cols-2">
          {[
            ['Pick the course', 'Play any public course you like and book the tee time yourself. Everyone pays for their own tee time, at the course.'],
            ['Agree on the score', 'One side reports the result and the other confirms it. If the loser reports it, it’s final right away. If someone doesn’t answer within a day, it’s final too. A dispute holds the money until an organizer decides.'],
            ['Get paid when you win', 'For paid matches, each stake is held on the player’s card and charged once the match is set. The winner gets the whole pot. If the match doesn’t fill, nobody is charged.'],
            ['Know the cost first', 'Our fee is added on top of the stake and shown before you join. Come alone or bring a partner.'],
          ].map(([h, b]) => (
            <div key={h}>
              <h2 className="text-3xl text-white">{h}</h2>
              <p className="mt-2 max-w-prose text-paper">{b}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="bg-sky">
        <div className="mx-auto max-w-wide px-4 py-14 sm:py-20">
          <p className="font-display text-[clamp(1.8rem,4.6vw,3.7rem)] font-black leading-[1.1] tracking-tight">
            Swope Memorial, Minor Park, Shamrock Hills, Tomahawk Hills, Heart of America, Drumm Farm, Royal Meadows,
            Painted Hills, Tiffany Greens, Blue Springs
          </p>
          <Link to="/courses" className="mt-5 inline-flex min-h-11 items-center text-lg font-bold underline underline-offset-4">
            See every Kansas City course
          </Link>
          <div className="mt-10 border-t-[3px] border-ink pt-5">
            <p className="text-sm">Free to join. You must be 18 or older and use your real name.</p>
            <div className="mt-3">
              <LegalFooter />
            </div>
          </div>
        </div>
      </footer>
      <BottomNav />
    </div>
  );
}
