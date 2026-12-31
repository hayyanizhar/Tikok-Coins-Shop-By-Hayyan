import { useState } from 'react';
import { Lock } from 'lucide-react';

interface AccessGateProps {
  initialError?: string;
  onUnlock: (token: string, expiresAt: number | null, serverNow: number) => void;
  onOpenAdmin: () => void;
}

export default function AccessGate({
  initialError = '',
  onUnlock,
  onOpenAdmin,
}: AccessGateProps) {
  const [keyInput, setKeyInput] = useState('');
  const [error, setError] = useState(initialError);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = keyInput.trim();
    if (!trimmed) {
      setError('Invalid or expired key');
      return;
    }

    setSubmitting(true);
    setError('');

    try {
      const response = await fetch('/api/access/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: trimmed }),
      });

      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        setError(
          'Backend server is not running on this host. Netlify Drop only hosts static files—use AI Studio Publish, Render, or Railway instead.',
        );
        return;
      }

      let payload: Record<string, unknown> = {};
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        payload = {};
      }

      if (!response.ok || typeof payload.token !== 'string') {
        setError(
          typeof payload.error === 'string' && payload.error.trim()
            ? payload.error
            : 'Invalid or expired key',
        );
        return;
      }

      onUnlock(
        payload.token,
        typeof payload.expiresAt === 'number' ? payload.expiresAt : null,
        typeof payload.serverNow === 'number' ? payload.serverNow : Date.now(),
      );
    } catch {
      setError('Unable to verify key right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#f1f2f5] flex flex-col items-center justify-center px-5 py-8 touch-manipulation">
      <div className="w-full max-w-[380px] bg-white rounded-[28px] px-7 py-10 shadow-[0_2px_16px_rgba(0,0,0,0.03)] text-center">
        {/* Title matching screenshot layout */}
        <div className="flex items-center justify-center gap-2 mb-7">
          <svg
            className="w-6 h-6 text-[#161823] shrink-0"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z" />
          </svg>
          <span className="text-[22px] font-extrabold tracking-tight text-[#161823]">
            Coins Studio Demo
          </span>
        </div>

        {/* Circular Lock Icon */}
        <div className="w-16 h-16 rounded-full bg-[#f2f3f5] flex items-center justify-center mx-auto mb-6">
          <Lock className="w-7 h-7 text-[#4b4f58]" strokeWidth={1.8} />
        </div>

        {/* Heading & Subtitle */}
        <h1 className="text-[24px] font-bold text-[#161823] tracking-tight">
          Enter access key
        </h1>
        <p className="text-[14.5px] text-[#3a3d46] leading-relaxed mt-2.5 mb-7 px-1">
          This studio is private. Enter the key you were given to continue.
        </p>

        {/* Access Key Form */}
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <input
            type="text"
            value={keyInput}
            onChange={(e) => {
              setKeyInput(e.target.value);
              if (error) setError('');
            }}
            placeholder="Access key"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className={`w-full h-[52px] px-4 rounded-xl border bg-white text-center text-[15px] text-[#161823] placeholder-[#71757f] focus:outline-none focus:ring-2 transition ${
              error
                ? 'border-[#e5484d] focus:border-[#e5484d] focus:ring-[#e5484d]/15'
                : 'border-[#e5e7eb] focus:border-[#676b76] focus:ring-[#676b76]/15'
            }`}
          />

          {error && (
            <p
              role="alert"
              className="text-[13.5px] font-medium text-[#d92d20] -mt-1"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full h-[52px] rounded-xl bg-[#676b76] hover:bg-[#555964] active:scale-[0.99] disabled:opacity-70 text-white font-semibold text-[16px] transition cursor-pointer flex items-center justify-center gap-2"
          >
            {submitting && (
              <svg
                className="w-4 h-4 animate-spin text-white"
                viewBox="0 0 24 24"
                fill="none"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="3"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                />
              </svg>
            )}
            <span>{submitting ? 'Unlocking...' : 'Unlock'}</span>
          </button>
        </form>

        {/* Admin Panel Link */}
        <button
          type="button"
          onClick={onOpenAdmin}
          className="mt-6 text-[15px] font-bold text-[#161823] hover:opacity-75 transition cursor-pointer"
        >
          Admin panel
        </button>
      </div>

      <p className="mt-5 text-[11.5px] text-[#7b808b] text-center max-w-[360px]">
        Visual demo only — not affiliated with TikTok. No real coins or payments are processed.
      </p>
    </div>
  );
}
