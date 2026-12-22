/**
 * Sign in — phone (SMS) primary, Google secondary (spec §3).
 * Golfers respond to texts, not emails, so SMS leads.
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signInWithPopup,
  signInWithRedirect,
  type ConfirmationResult,
} from 'firebase/auth';
import { auth, googleProvider, firebaseConfigured } from '@/lib/firebase';
import { Button, Field, Rule } from '@/components/ui';
import { Mark } from '@/components/Mark';

function normalizeUsPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return raw.startsWith('+') ? raw : `+${digits}`;
}

/** Firebase auth errors in plain words, with a way forward — never dev-speak. */
function friendlyAuthError(e: unknown): string {
  const code = (e as { code?: string }).code ?? '';
  if (code.includes('invalid-phone-number')) return 'That phone number doesn\'t look right. Use a 10-digit US number.';
  if (code.includes('too-many-requests')) return 'Too many attempts from this device. Wait a few minutes and try again, or continue with Google below.';
  if (code.includes('operation-not-allowed')) return 'Phone sign-in isn\'t enabled on this deployment yet. Continue with Google below.';
  if (code.includes('popup-blocked') || code.includes('popup-closed')) return 'The Google window was blocked or closed. Trying again will redirect instead.';
  if (code.includes('network-request-failed')) return 'Network hiccup. Check your connection and try again.';
  return 'Something went wrong sending the code. Try again, or continue with Google below.';
}

export function SignIn() {
  const nav = useNavigate();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [stage, setStage] = useState<'phone' | 'code'>('phone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmation = useRef<ConfirmationResult | null>(null);
  const verifier = useRef<RecaptchaVerifier | null>(null);

  async function sendCode() {
    setError(null);
    setBusy(true);
    try {
      if (!verifier.current) {
        verifier.current = new RecaptchaVerifier(auth, 'recaptcha', {
          size: 'invisible',
        });
      }
      confirmation.current = await signInWithPhoneNumber(
        auth,
        normalizeUsPhone(phone),
        verifier.current,
      );
      setStage('code');
    } catch (e) {
      setError(friendlyAuthError(e));
      // A consumed invisible-reCAPTCHA token makes every retry fail until the
      // verifier is rebuilt — clear it so "try again" actually can.
      try {
        verifier.current?.clear();
      } catch {
        /* already gone */
      }
      verifier.current = null;
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode() {
    if (!confirmation.current) {
      // The confirmation was lost (e.g. page state reset) — silent no-op is
      // the worst outcome; send them back to re-request a code.
      setError('That code expired. Request a new one.');
      setStage('phone');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await confirmation.current.confirm(code);
      // onAuthStateChanged in AuthContext takes it from here.
    } catch {
      setError('That code did not match. Try again, or resend.');
    } finally {
      setBusy(false);
    }
  }

  async function google() {
    setError(null);
    setBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      if (code.includes('popup-blocked') || code.includes('popup-closed') || code.includes('cancelled-popup-request')) {
        // Popup-hostile contexts (iOS standalone, blockers) → full redirect.
        await signInWithRedirect(auth, googleProvider).catch((e2) => setError(friendlyAuthError(e2)));
      } else {
        setError(friendlyAuthError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative mx-auto flex min-h-dvh max-w-sm flex-col justify-center overflow-hidden px-6">
      {/* Faint bracket rails — the draw sheet ghosted behind the sign-in. */}
      <svg
        className="pointer-events-none absolute inset-0 -z-10 h-full w-full text-rule"
        viewBox="0 0 400 800"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        aria-hidden="true"
      >
        <path d="M-20 80 H60 V180 H140 M-20 280 H60 V180" opacity="0.6" />
        <path d="M140 180 H220 V330 H300" opacity="0.45" />
        <path d="M-20 520 H60 V620 H140 M-20 720 H60 V620" opacity="0.6" />
        <path d="M140 620 H220 V330" opacity="0.45" />
        <path d="M300 330 H380" opacity="0.35" />
        <circle cx="385" cy="330" r="5" fill="#FFFFFF" stroke="currentColor" strokeWidth="1.5" opacity="0.7" />
      </svg>

      <div className="relative mb-8 text-center">
        <Mark className="mx-auto mb-3 h-12 w-12 text-tournament" />
        <h1 className="text-4xl">The Draw</h1>
        <p className="mt-2 text-sm text-ink-soft">
          Sign up or sign in with your phone. Joining is free.
        </p>
      </div>

      {!firebaseConfigured && (
        <div className="mb-4 rounded-sm border border-stale/40 bg-stale/10 p-3 text-sm text-ink-soft">
          Sign-in isn't available yet. This deployment is missing its Firebase
          configuration. Add the <code>VITE_FIREBASE_*</code> keys to enable it.
        </div>
      )}

      {stage === 'phone' ? (
        <div className="space-y-4">
          <Field label="Mobile number" hint="We text deadline-critical updates.">
            <input
              className="field-input tnum"
              inputMode="tel"
              autoComplete="tel"
              placeholder="(816) 555-0134"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || !firebaseConfigured || phone.replace(/\D/g, '').length < 10}
            onClick={sendCode}
          >
            {busy ? 'Sending…' : 'Text me a code'}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <Field label="Verification code" hint={`Sent to ${phone}.`}>
            <input
              className="field-input tnum tracking-[0.5em] text-center text-lg"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || code.length < 6}
            onClick={verifyCode}
          >
            {busy ? 'Verifying…' : 'Sign in'}
          </Button>
          <Button variant="quiet" className="w-full" disabled={busy} onClick={sendCode}>
            Resend code
          </Button>
          <Button variant="quiet" className="w-full" onClick={() => setStage('phone')}>
            Use a different number
          </Button>
        </div>
      )}

      <div className="my-6 flex items-center gap-3">
        <Rule className="flex-1" />
        <span className="text-xs text-ink-faint">or</span>
        <Rule className="flex-1" />
      </div>

      <Button variant="ghost" className="w-full" disabled={!firebaseConfigured || busy} onClick={google}>
        {busy ? '…' : 'Continue with Google'}
      </Button>

      {error && <p className="mt-4 text-sm text-tournament">{error}</p>}
      <div id="recaptcha" />

      <p className="mt-8 text-center text-xs text-ink-faint">
        18+ only. By continuing you accept the Terms of Service and the liability
        waiver &amp; assumption of risk.
      </p>
      <button
        type="button"
        className="btn-quiet mx-auto mt-4"
        onClick={() => {
          // Opened from a link, there is no earlier page of ours to go back to.
          const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
          if (idx > 0) nav(-1);
          else nav('/');
        }}
      >
        Keep looking around
      </button>
    </div>
  );
}
