import type { Config } from 'tailwindcss';

// Design system: light blue and navy, chosen by Jack 2026-12-24. Everything is a
// spot in a match: a navy block is taken, a white box is one you can take. So
// white is kept for things you can tap or fill in. Square corners throughout.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    borderRadius: { none: '0', sm: '0', DEFAULT: '0', md: '0', lg: '0', xl: '0', full: '9999px' },
    extend: {
      colors: {
        // The brand ground: header, home page, featured blocks.
        sky: '#A9CDE8',
        // The page behind lists and forms, and two steps either side of it.
        paper: {
          DEFAULT: '#DDECF7',
          raised: '#EDF5FB',
          sunken: '#C8DFF1',
        },
        // Navy: type, heavy lines and taken spots.
        ink: {
          DEFAULT: '#14264F',
          soft: '#33466F',
          faint: '#465880',
        },
        rule: {
          DEFAULT: '#9DBEDB',
          strong: '#5F7FA8',
        },
        // Primary actions and anything selected or won. The same navy as the type.
        tournament: {
          DEFAULT: '#14264F',
          soft: '#2B4175',
        },
        // Happening now. White, so it only works on navy or with a navy edge.
        flag: '#FFFFFF',
        // Something went wrong, or a tap that can't be undone. Never decoration.
        error: '#B3261E',
        // Confirmed, paid, won money.
        pine: {
          DEFAULT: '#14264F',
          soft: '#2B4175',
        },
        // How recently a handicap was checked.
        fresh: '#14264F', // under 30 days
        stale: '#7A4B00', // 30 to 90 days
        expired: '#465880', // beyond 90, or self-declared
      },
      fontFamily: {
        // Headlines, player names, tee times and scores.
        display: ['Besley', 'Rockwell', 'Georgia', 'serif'],
        // Everything you read or tap.
        sans: ['"Libre Franklin"', 'Arial', 'sans-serif'],
        mono: ['"Libre Franklin"', 'Arial', 'sans-serif'],
      },
      fontVariantNumeric: {
        tabular: 'tabular-nums',
      },
      maxWidth: {
        sheet: '48rem',
        wide: '72rem',
      },
    },
  },
} satisfies Config;
