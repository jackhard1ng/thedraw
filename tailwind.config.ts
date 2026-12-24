import type { Config } from 'tailwindcss';

// Design system — spec §8, reskinned per addendum feedback: bracket-poster style,
// in deep green. The reference is still the printed draw sheet, but now the
// bracket poster: white sheet, near-black ink, a single deep green for
// advancement and wins, and flag yellow for anything live.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Base: plain white, with a warm neutral for insets
        paper: {
          DEFAULT: '#FFFFFF',
          raised: '#FFFFFF',
          sunken: '#F1F2EE',
        },
        // Ink: near-black, high contrast
        ink: {
          DEFAULT: '#17201B',
          soft: '#404944',
          faint: '#646B66',
        },
        // Rule lines: neutral gray for bracket rails and table dividers
        rule: {
          DEFAULT: '#DCDED8',
          strong: '#B4B8AF',
        },
        // Accent: deep green for advancement, wins, and live state
        tournament: {
          DEFAULT: '#0F4D33',
          soft: '#1B6B49',
        },
        // Flag yellow: things happening now (live events, unread alerts). Always
        // paired with ink text; never used for body copy.
        flag: '#FFCF33',
        // Something went wrong, or a tap that can't be undone. Never decoration.
        error: '#B3261E',
        // Support: muted green, secondary only
        pine: {
          DEFAULT: '#2F5D48',
          soft: '#4C7A64',
        },
        // Semantic: verification freshness badges
        fresh: '#1F7A4D', // green   — under 30 days
        stale: '#B8860B', // amber   — 30-90 days
        expired: '#646B66', // gray  — beyond 90 / self-declared
      },
      fontFamily: {
        // Headers: condensed sans, uppercase — bracket poster energy
        display: ['"Barlow Semi Condensed"', 'Oswald', 'Arial Narrow', 'sans-serif'],
        // Body: clean humanist sans
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        // Numerals: monospaced with tabular figures — non-negotiable (§8)
        mono: ['"Roboto Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      fontVariantNumeric: {
        tabular: 'tabular-nums',
      },
      maxWidth: {
        sheet: '48rem',
      },
    },
  },
} satisfies Config;
