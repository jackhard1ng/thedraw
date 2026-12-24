/** "Sat, May 8, 10:00 AM", in Kansas City. */
export const teeText = (ms: number) =>
  new Date(ms).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: 'America/Chicago',
  });
