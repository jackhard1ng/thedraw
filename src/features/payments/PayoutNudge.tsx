/**
 * Asks a player in a paid game to add their bank details before they play, so
 * a win is sent instead of waiting on a form. Shows nothing once it's done.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui';
import { checkPayoutStatus } from '@/lib/callable';

export function PayoutNudge() {
  const [status, setStatus] = useState<{ onboarded: boolean; started: boolean } | null>(null);
  useEffect(() => {
    checkPayoutStatus({})
      .then((r) => setStatus(r.data))
      .catch(() => {}); // can't tell, so don't nag
  }, []);
  if (!status || status.onboarded) return null;
  return (
    <Card className="mt-4 p-4">
      <p className="font-display text-lg font-semibold text-ink">Set up how you get paid</p>
      <p className="mt-1 text-sm text-ink-soft">
        Add your bank details with Stripe now, and if you win, your money is sent without you doing anything. You only
        do this once.
      </p>
      <Link to="/payouts" className="btn-primary mt-3 w-full">
        {status.started ? 'Finish payout setup' : 'Set up payouts'}
      </Link>
    </Card>
  );
}
