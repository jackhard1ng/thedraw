/** The days and times of day someone can play, before a tee time is set. */
export const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export const PARTS = [
  { id: 'morning', label: 'Morning', hint: 'before 11' },
  { id: 'midday', label: 'Midday', hint: '11 to 2' },
  { id: 'afternoon', label: 'Afternoon', hint: '2 to 5' },
  { id: 'evening', label: 'Evening', hint: 'after 5' },
];

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** "Saturday or Sunday", "Monday, Tuesday or Friday" */
export const orList = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);

export const daysText = (days: string[] | null | undefined) =>
  days?.length === 7 ? 'Any day' : days?.length ? orList(DAYS.filter((d) => days.includes(d)).map(cap)) : 'Any day';

/** "morning or midday", or null when any time works. */
export const partsText = (parts: string[] | null | undefined) =>
  parts?.length && parts.length < PARTS.length ? orList(PARTS.filter((p) => parts.includes(p.id)).map((p) => p.id)) : null;
