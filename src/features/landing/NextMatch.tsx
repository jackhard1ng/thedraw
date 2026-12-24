/**
 * The top of the home page: the next real round with an open spot, drawn as a
 * bracket with a line missing. Tapping the open spot fills it and draws the
 * line, then goes to sign-up, which returns them to that round.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { rememberPage } from '@/lib/returnTo';
import { formatTeeTime } from '@/lib/format';
import { formatIndex } from '@/lib/handicap';
import { shortCourse, useCourseName } from '@/features/courses/useCourseName';
import { useRoundPosts, type PostWithId } from '@/features/board/useRoundPosts';

const NOBODY = new Set<string>();
const NAME = 'min-w-0 break-words font-display text-[1.7rem] font-extrabold leading-tight tracking-tight sm:text-5xl';
const BOX = 'flex min-h-[4.75rem] w-full items-center justify-between gap-3 px-4 py-2 text-left sm:min-h-[6.5rem] sm:px-6';

/** The soonest booked round someone could still take a spot in. */
function pickNext(posts: PostWithId[]): PostWithId | null {
  const at = (p: PostWithId) => p.timing.fixedTime?.toMillis() ?? Infinity;
  return (
    posts
      .filter((p) => p.creatorName && p.timing.fixedTime && p.slotsFilled < p.slotsTotal)
      .sort((a, b) => at(a) - at(b))[0] ?? null
  );
}

export function NextMatch() {
  const nav = useNavigate();
  const posts = useRoundPosts('kc', NOBODY);
  const post = posts ? pickNext(posts) : null;
  const course = useCourseName(post?.course.placeId);
  const [taken, setTaken] = useState(false);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function take() {
    if (taken) return;
    rememberPage(post ? `/post/${post.id}` : '/post/new');
    setTaken(true);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    timer.current = window.setTimeout(() => nav('/join'), still ? 0 : 900);
  }

  const left = post ? post.slotsTotal - post.slotsFilled : 0;
  const line = 'absolute bg-ink motion-reduce:transition-none';
  return (
    <div className="flex flex-col gap-x-0 gap-y-5 lg:flex-row lg:items-stretch">
      <div className="flex min-w-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col gap-3 sm:gap-5">
          {post ? (
            <div className={`${BOX} bg-ink text-white`}>
              <span className={NAME}>{post.creatorName}</span>
              {post.creatorIndex != null && (
                <span className="tnum text-lg font-semibold text-sky">{formatIndex(post.creatorIndex)}</span>
              )}
            </div>
          ) : (
            <div className={`${BOX} border-4 border-ink`}>
              <span className={NAME}>{posts ? 'A golfer near you' : ''}</span>
            </div>
          )}
          <button
            type="button"
            onClick={take}
            className={`${BOX} relative overflow-hidden border-4 border-ink bg-white`}
          >
            <span
              aria-hidden="true"
              className={`absolute inset-0 origin-left bg-ink transition-transform duration-300 ease-out motion-reduce:transition-none ${taken ? 'scale-x-100' : 'scale-x-0'}`}
            />
            <span className={`relative ${NAME} ${taken ? 'text-white' : ''}`}>{taken ? 'You' : 'Your name here'}</span>
            {!taken && <span className="relative text-lg font-bold underline underline-offset-4">Join</span>}
          </button>
        </div>
        {/* The bracket: the top arm is there, the rest draws in when you join. */}
        <div aria-hidden="true" className="relative -mr-4 w-9 shrink-0 lg:mr-6 lg:w-24">
          <span className={`${line} left-0 top-1/4 h-1 w-1/2`} />
          <span className={`${line} left-1/2 top-1/4 h-1/4 w-1 -translate-x-full`} />
          <span className={`${line} bottom-1/4 left-0 h-1 w-1/2 origin-left transition-transform delay-200 duration-150 ${taken ? '' : 'scale-x-0'}`} />
          <span className={`${line} bottom-1/4 left-1/2 h-1/4 w-1 origin-bottom -translate-x-full transition-transform delay-300 duration-200 ${taken ? '' : 'scale-y-0'}`} />
          <span className={`${line} left-1/2 top-1/2 h-1 w-1/2 origin-left -translate-y-1/2 transition-transform delay-500 duration-200 ${taken ? '' : 'scale-x-0'}`} />
        </div>
      </div>
      <div className="order-first flex flex-col justify-center lg:order-none lg:w-64">
        {post ? (
          <>
            <p className="font-display text-2xl font-extrabold leading-tight sm:text-3xl">{course ? shortCourse(course) : 'Course not picked yet'}</p>
            <p className="mt-1.5 text-lg">{formatTeeTime(post.timing.fixedTime)}</p>
            <p className="text-lg">{left === 1 ? '1 spot left' : `${left} spots left`}</p>
          </>
        ) : posts ? (
          <>
            <p className="font-display text-2xl font-extrabold leading-tight sm:text-3xl">Start the first one</p>
            <p className="mt-1.5 text-lg">Post a round and we’ll show it to players near your handicap.</p>
          </>
        ) : null}
      </div>
    </div>
  );
}
