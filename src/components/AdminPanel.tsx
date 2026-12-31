import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Clock,
  Copy,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';

type KeyDuration = '1m' | '10m' | '1h' | '24h' | '1mo' | '1y' | 'permanent';
type KeyStatus = 'active' | 'expired' | 'disabled';

interface AccessKeyRecord {
  id: number;
  keyValue: string;
  duration: KeyDuration;
  status: KeyStatus;
  createdAt: number;
  expiresAt: number | null;
}

interface AdminPanelProps {
  adminToken: string | null;
  onAdminLogin: (token: string) => void;
  onAdminLogout: () => void;
  onBack: () => void;
}

const DURATION_OPTIONS: { value: KeyDuration; label: string; shortLabel: string }[] = [
  { value: '1m', label: '1 minute', shortLabel: '1m' },
  { value: '10m', label: '10 minutes', shortLabel: '10m' },
  { value: '1h', label: '1 hour', shortLabel: '1h' },
  { value: '24h', label: '24 hours', shortLabel: '24h' },
  { value: '1mo', label: '1 month', shortLabel: '1 month' },
  { value: '1y', label: '1 year', shortLabel: '1 year' },
  { value: 'permanent', label: 'Permanent access', shortLabel: 'Permanent' },
];

function formatDateTime(ts: number | null): string {
  if (ts === null) return 'Never';
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatRemaining(expiresAt: number | null, status: KeyStatus, now: number): string {
  if (status === 'disabled') return 'Disabled';
  if (expiresAt === null) return 'Permanent';
  const remainingMs = expiresAt - now;
  if (remainingMs <= 0) return 'Expired';

  const totalSec = Math.floor(remainingMs / 1000);
  if (totalSec < 60) return `${totalSec}s left`;

  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return `${totalMin}m ${sec}s left`;

  const totalHours = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (totalHours < 24) return `${totalHours}h ${min}m left`;

  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return `${days}d ${hours}h left`;
}

function getEffectiveStatus(record: AccessKeyRecord, now: number): KeyStatus {
  if (record.status === 'disabled') return 'disabled';
  if (record.status === 'expired') return 'expired';
  if (record.expiresAt !== null && record.expiresAt <= now) return 'expired';
  return 'active';
}

export default function AdminPanel({
  adminToken,
  onAdminLogin,
  onAdminLogout,
  onBack,
}: AdminPanelProps) {
  const [authMode, setAuthMode] = useState<'loading' | 'env' | 'claimed' | 'unset'>(
    'loading',
  );
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [confirmAdminKeyInput, setConfirmAdminKeyInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [keys, setKeys] = useState<AccessKeyRecord[]>([]);
  const [keysLoading, setKeysLoading] = useState(false);
  const [keysError, setKeysError] = useState('');
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [clockOffsetMs, setClockOffsetMs] = useState(0);

  const [selectedDuration, setSelectedDuration] = useState<KeyDuration>('24h');
  const [customKeyInput, setCustomKeyInput] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [lastCreatedKey, setLastCreatedKey] = useState<AccessKeyRecord | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [extendingId, setExtendingId] = useState<number | null>(null);
  const [extendDuration, setExtendDuration] = useState<KeyDuration>('1h');
  const [pendingActionId, setPendingActionId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AccessKeyRecord | null>(null);

  // Tick every second so remaining times stay live and expired keys flip automatically.
  useEffect(() => {
    const id = window.setInterval(() => {
      setClockNow(Date.now() + clockOffsetMs);
    }, 1000);
    return () => window.clearInterval(id);
  }, [clockOffsetMs]);

  const loadAdminStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/status');
      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        setAuthMode('claimed');
        setAuthError(
          'Backend server is not running on this host. Netlify Drop only hosts static files—use AI Studio Publish, Render, or Railway instead.',
        );
        return;
      }
      const data = (await res.json()) as { mode?: string };
      if (data.mode === 'env' || data.mode === 'claimed' || data.mode === 'unset') {
        setAuthMode(data.mode);
      } else {
        setAuthMode('claimed');
      }
    } catch {
      setAuthMode('claimed');
      setAuthError('Unable to reach server. Please try again.');
    }
  }, []);

  useEffect(() => {
    if (!adminToken) {
      void loadAdminStatus();
    }
  }, [adminToken, loadAdminStatus]);

  const fetchKeys = useCallback(
    async (token: string) => {
      setKeysLoading(true);
      setKeysError('');
      try {
        const res = await fetch('/api/admin/keys', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          onAdminLogout();
          return;
        }
        const data = (await res.json()) as {
          keys?: AccessKeyRecord[];
          serverNow?: number;
          error?: string;
        };
        if (!res.ok || !Array.isArray(data.keys)) {
          setKeysError(data.error ?? 'Failed to load access keys.');
          return;
        }
        if (typeof data.serverNow === 'number') {
          const offset = data.serverNow - Date.now();
          setClockOffsetMs(offset);
          setClockNow(Date.now() + offset);
        }
        setKeys(data.keys);
      } catch {
        setKeysError('Could not connect to the server.');
      } finally {
        setKeysLoading(false);
      }
    },
    [onAdminLogout],
  );

  useEffect(() => {
    if (adminToken) {
      void fetchKeys(adminToken);
    }
  }, [adminToken, fetchKeys]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');

    const trimmed = adminKeyInput.trim();
    if (!trimmed) {
      setAuthError('Please enter your admin key.');
      return;
    }

    if (authMode === 'unset') {
      if (trimmed.length < 6) {
        setAuthError('Admin key must be at least 6 characters.');
        return;
      }
      if (trimmed !== confirmAdminKeyInput.trim()) {
        setAuthError('Admin keys do not match.');
        return;
      }
    }

    setAuthSubmitting(true);
    try {
      const endpoint = authMode === 'unset' ? '/api/admin/setup' : '/api/admin/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminKey: trimmed }),
      });

      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        setAuthError(
          'Backend server is not running on this host. Netlify Drop only hosts static files—use AI Studio Publish, Render, or Railway instead.',
        );
        return;
      }

      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || typeof data.token !== 'string') {
        setAuthError(data.error ?? 'Wrong admin key.');
        return;
      }

      setAdminKeyInput('');
      setConfirmAdminKeyInput('');
      onAdminLogin(data.token);
    } catch {
      setAuthError('Unable to reach server. Please try again.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (adminToken) {
      try {
        await fetch('/api/admin/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
        });
      } catch {
        // Clear local session regardless.
      }
    }
    setKeys([]);
    setLastCreatedKey(null);
    onAdminLogout();
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setCreating(true);
    setCreateError('');

    try {
      const res = await fetch('/api/admin/keys', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          duration: selectedDuration,
          customKey: customKeyInput.trim() || undefined,
        }),
      });
      if (res.status === 401) {
        onAdminLogout();
        return;
      }
      const data = (await res.json()) as {
        key?: AccessKeyRecord;
        serverNow?: number;
        error?: string;
      };
      if (!res.ok || !data.key) {
        setCreateError(data.error ?? 'Could not create access key.');
        return;
      }
      if (typeof data.serverNow === 'number') {
        const offset = data.serverNow - Date.now();
        setClockOffsetMs(offset);
        setClockNow(Date.now() + offset);
      }
      setLastCreatedKey(data.key);
      setKeys((prev) => [data.key!, ...prev]);
      setCustomKeyInput('');
    } catch {
      setCreateError('Unable to create key right now.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async (value: string, copyKey: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedId(copyKey);
    window.setTimeout(() => {
      setCopiedId((current) => (current === copyKey ? null : current));
    }, 1800);
  };

  const handleToggleDisable = async (record: AccessKeyRecord) => {
    if (!adminToken) return;
    setPendingActionId(record.id);
    const action = record.status === 'disabled' ? 'enable' : 'disable';
    try {
      const res = await fetch(`/api/admin/keys/${record.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ action }),
      });
      if (res.status === 401) {
        onAdminLogout();
        return;
      }
      const data = (await res.json()) as {
        key?: AccessKeyRecord;
        serverNow?: number;
        error?: string;
      };
      if (!res.ok || !data.key) {
        setKeysError(data.error ?? 'Could not update key.');
        return;
      }
      if (typeof data.serverNow === 'number') {
        const offset = data.serverNow - Date.now();
        setClockOffsetMs(offset);
        setClockNow(Date.now() + offset);
      }
      setKeys((prev) => prev.map((k) => (k.id === data.key!.id ? data.key! : k)));
      if (lastCreatedKey?.id === data.key.id) {
        setLastCreatedKey(data.key);
      }
    } catch {
      setKeysError('Could not update key right now.');
    } finally {
      setPendingActionId(null);
    }
  };

  const handleExtendKey = async (record: AccessKeyRecord) => {
    if (!adminToken) return;
    setPendingActionId(record.id);
    try {
      const res = await fetch(`/api/admin/keys/${record.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ action: 'extend', duration: extendDuration }),
      });
      if (res.status === 401) {
        onAdminLogout();
        return;
      }
      const data = (await res.json()) as {
        key?: AccessKeyRecord;
        serverNow?: number;
        error?: string;
      };
      if (!res.ok || !data.key) {
        setKeysError(data.error ?? 'Could not extend key.');
        return;
      }
      if (typeof data.serverNow === 'number') {
        const offset = data.serverNow - Date.now();
        setClockOffsetMs(offset);
        setClockNow(Date.now() + offset);
      }
      setKeys((prev) => prev.map((k) => (k.id === data.key!.id ? data.key! : k)));
      if (lastCreatedKey?.id === data.key.id) {
        setLastCreatedKey(data.key);
      }
      setExtendingId(null);
    } catch {
      setKeysError('Could not extend key right now.');
    } finally {
      setPendingActionId(null);
    }
  };

  const confirmDeleteKey = async () => {
    if (!adminToken || !deleteTarget) return;
    const targetId = deleteTarget.id;
    setPendingActionId(targetId);
    try {
      const res = await fetch(`/api/admin/keys/${targetId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status === 401) {
        onAdminLogout();
        return;
      }
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        setKeysError(data.error ?? 'Could not delete key.');
        return;
      }
      setKeys((prev) => prev.filter((k) => k.id !== targetId));
      if (lastCreatedKey?.id === targetId) {
        setLastCreatedKey(null);
      }
      setDeleteTarget(null);
    } catch {
      setKeysError('Could not delete key right now.');
    } finally {
      setPendingActionId(null);
    }
  };

  // =========================================================
  // UNAUTHENTICATED: ADMIN LOGIN / FIRST-RUN SETUP
  // =========================================================
  if (!adminToken) {
    return (
      <div className="min-h-screen w-full bg-[#f1f2f5] flex flex-col items-center justify-center px-5 py-8 touch-manipulation">
        <div className="w-full max-w-[380px] bg-white rounded-[28px] px-7 py-9 shadow-[0_2px_16px_rgba(0,0,0,0.03)] text-center">
          <div className="w-16 h-16 rounded-full bg-[#f2f3f5] flex items-center justify-center mx-auto mb-5">
            <ShieldCheck className="w-7 h-7 text-[#4b4f58]" strokeWidth={1.8} />
          </div>

          <h1 className="text-[23px] font-bold text-[#161823] tracking-tight">
            {authMode === 'unset' ? 'Set up admin key' : 'Admin panel'}
          </h1>
          <p className="text-[14px] text-[#3a3d46] leading-relaxed mt-2 mb-6">
            {authMode === 'unset'
              ? 'No admin key is set yet. Choose a private admin key (or configure ADMIN_KEY in Secrets).'
              : 'Enter your private admin key to create and manage demo access keys.'}
          </p>

          {authMode === 'loading' ? (
            <div className="py-6 flex justify-center">
              <div className="w-6 h-6 rounded-full border-2 border-[#e5e7eb] border-t-[#161823] animate-spin" />
            </div>
          ) : (
            <form onSubmit={(e) => void handleAuthSubmit(e)} className="space-y-3.5">
              <input
                type="password"
                value={adminKeyInput}
                onChange={(e) => {
                  setAdminKeyInput(e.target.value);
                  if (authError) setAuthError('');
                }}
                placeholder={authMode === 'unset' ? 'Choose admin key' : 'Admin key'}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="w-full h-[50px] px-4 rounded-xl border border-[#e5e7eb] bg-white text-center text-[15px] text-[#161823] placeholder-[#71757f] focus:outline-none focus:border-[#676b76] focus:ring-2 focus:ring-[#676b76]/15 transition"
              />

              {authMode === 'unset' && (
                <input
                  type="password"
                  value={confirmAdminKeyInput}
                  onChange={(e) => {
                    setConfirmAdminKeyInput(e.target.value);
                    if (authError) setAuthError('');
                  }}
                  placeholder="Confirm admin key"
                  autoComplete="off"
                  className="w-full h-[50px] px-4 rounded-xl border border-[#e5e7eb] bg-white text-center text-[15px] text-[#161823] placeholder-[#71757f] focus:outline-none focus:border-[#676b76] focus:ring-2 focus:ring-[#676b76]/15 transition"
                />
              )}

              {authError && (
                <p role="alert" className="text-[13px] font-medium text-[#d92d20]">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full h-[50px] rounded-xl bg-[#676b76] hover:bg-[#555964] active:scale-[0.99] disabled:opacity-70 text-white font-semibold text-[15px] transition cursor-pointer"
              >
                {authSubmitting
                  ? 'Please wait...'
                  : authMode === 'unset'
                    ? 'Save & open panel'
                    : 'Sign in'}
              </button>
            </form>
          )}

          <button
            type="button"
            onClick={onBack}
            className="mt-5 inline-flex items-center gap-1.5 text-[14.5px] font-semibold text-[#161823] hover:opacity-70 transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Coins Studio Demo</span>
          </button>
        </div>
      </div>
    );
  }

  // =========================================================
  // AUTHENTICATED: ADMIN DASHBOARD
  // =========================================================
  const activeCount = keys.filter((k) => getEffectiveStatus(k, clockNow) === 'active').length;
  const expiredCount = keys.filter((k) => getEffectiveStatus(k, clockNow) === 'expired').length;
  const disabledCount = keys.filter((k) => getEffectiveStatus(k, clockNow) === 'disabled').length;

  return (
    <div className="min-h-screen w-full bg-[#f1f2f5] pb-12 touch-manipulation">
      {/* Top Admin Header */}
      <header className="sticky top-0 z-30 bg-white border-b border-[#e5e7eb]">
        <div className="max-w-[640px] mx-auto px-4 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="p-2 -ml-2 rounded-full hover:bg-[#f2f3f5] text-[#161823] transition cursor-pointer"
              aria-label="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-[16px] font-bold text-[#161823] truncate">
                Admin panel
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#e5e7eb] text-[13px] font-semibold text-[#161823] hover:bg-[#f2f3f5] transition cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Log out</span>
          </button>
        </div>
      </header>

      <main className="max-w-[640px] mx-auto px-4 pt-4 space-y-4">
        {/* Status Summary Row */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="bg-white rounded-2xl p-3.5 text-center shadow-[0_1px_3px_rgba(0,0,0,0.03)] border border-[#ebedf0]">
            <div className="text-[20px] font-bold text-[#00a862]">{activeCount}</div>
            <div className="text-[12px] font-medium text-[#676b76]">Active</div>
          </div>
          <div className="bg-white rounded-2xl p-3.5 text-center shadow-[0_1px_3px_rgba(0,0,0,0.03)] border border-[#ebedf0]">
            <div className="text-[20px] font-bold text-[#d92d20]">{expiredCount}</div>
            <div className="text-[12px] font-medium text-[#676b76]">Expired</div>
          </div>
          <div className="bg-white rounded-2xl p-3.5 text-center shadow-[0_1px_3px_rgba(0,0,0,0.03)] border border-[#ebedf0]">
            <div className="text-[20px] font-bold text-[#676b76]">{disabledCount}</div>
            <div className="text-[12px] font-medium text-[#676b76]">Disabled</div>
          </div>
        </div>

        {/* Create Access Key Card */}
        <section className="bg-white rounded-2xl p-4 sm:p-5 shadow-[0_1px_4px_rgba(0,0,0,0.03)] border border-[#ebedf0]">
          <div className="flex items-center gap-2 mb-3.5">
            <div className="w-8 h-8 rounded-full bg-[#f2f3f5] flex items-center justify-center">
              <KeyRound className="w-4 h-4 text-[#161823]" />
            </div>
            <h2 className="text-[16px] font-bold text-[#161823]">Create access key</h2>
          </div>

          <form onSubmit={(e) => void handleCreateKey(e)} className="space-y-4">
            <div>
              <div className="text-[13px] font-semibold text-[#3a3d46] mb-2">
                Key duration
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {DURATION_OPTIONS.map((opt) => {
                  const selected = selectedDuration === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setSelectedDuration(opt.value)}
                      className={`h-10 px-2.5 rounded-xl text-[13px] font-semibold border transition cursor-pointer ${
                        selected
                          ? 'bg-[#161823] text-white border-[#161823]'
                          : 'bg-[#f8f9fa] text-[#161823] border-[#e5e7eb] hover:bg-[#eef0f3]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label
                htmlFor="customKeyInput"
                className="block text-[13px] font-semibold text-[#3a3d46] mb-1.5"
              >
                Custom key <span className="font-normal text-[#7b808b]">(optional)</span>
              </label>
              <input
                id="customKeyInput"
                type="text"
                value={customKeyInput}
                onChange={(e) => {
                  setCustomKeyInput(e.target.value);
                  if (createError) setCreateError('');
                }}
                placeholder="Leave blank to auto-generate a random key"
                autoComplete="off"
                spellCheck={false}
                className="w-full h-11 px-3.5 rounded-xl border border-[#e5e7eb] bg-white text-[14px] text-[#161823] placeholder-[#8c9099] focus:outline-none focus:border-[#676b76] focus:ring-2 focus:ring-[#676b76]/15 transition"
              />
            </div>

            {createError && (
              <p role="alert" className="text-[13px] font-medium text-[#d92d20]">
                {createError}
              </p>
            )}

            <button
              type="submit"
              disabled={creating}
              className="w-full h-11 rounded-xl bg-[#676b76] hover:bg-[#555964] active:scale-[0.99] disabled:opacity-70 text-white font-semibold text-[15px] transition flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{creating ? 'Creating...' : 'Create Key'}</span>
            </button>
          </form>

          {/* Newly Created Key Banner */}
          {lastCreatedKey && (
            <div className="mt-4 p-3.5 rounded-xl bg-[#f3f9f6] border border-[#cdebd9] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[#00a862] uppercase tracking-wide">
                  Key created
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy(lastCreatedKey.keyValue, 'latest')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#cdebd9] text-[12px] font-semibold text-[#161823] hover:bg-[#eef7f2] transition cursor-pointer"
                >
                  {copiedId === 'latest' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#00a862]" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Key</span>
                    </>
                  )}
                </button>
              </div>
              <div className="font-mono text-[15px] font-bold text-[#161823] break-all">
                {lastCreatedKey.keyValue}
              </div>
              <div className="text-[12px] text-[#3a3d46] flex flex-wrap gap-x-3 gap-y-1">
                <span>Created: {formatDateTime(lastCreatedKey.createdAt)}</span>
                <span>Expires: {formatDateTime(lastCreatedKey.expiresAt)}</span>
                <span>
                  Status:{' '}
                  <strong className="capitalize">
                    {getEffectiveStatus(lastCreatedKey, clockNow)}
                  </strong>
                </span>
              </div>
            </div>
          )}
        </section>

        {/* All Access Keys List */}
        <section className="bg-white rounded-2xl p-4 sm:p-5 shadow-[0_1px_4px_rgba(0,0,0,0.03)] border border-[#ebedf0]">
          <div className="flex items-center justify-between mb-3.5">
            <h2 className="text-[16px] font-bold text-[#161823]">
              All access keys ({keys.length})
            </h2>
            <button
              type="button"
              onClick={() => adminToken && void fetchKeys(adminToken)}
              disabled={keysLoading}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12.5px] font-semibold text-[#3a3d46] hover:bg-[#f2f3f5] transition cursor-pointer disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${keysLoading ? 'animate-spin' : ''}`}
              />
              <span>Refresh</span>
            </button>
          </div>

          {keysError && (
            <div
              role="alert"
              className="mb-3 p-3 rounded-xl bg-[#fef3f2] border border-[#fecdca] text-[13px] font-medium text-[#d92d20]"
            >
              {keysError}
            </div>
          )}

          {keysLoading && keys.length === 0 ? (
            <div className="py-10 flex justify-center">
              <div className="w-6 h-6 rounded-full border-2 border-[#e5e7eb] border-t-[#161823] animate-spin" />
            </div>
          ) : keys.length === 0 ? (
            <div className="py-10 text-center text-[14px] text-[#676b76]">
              No access keys created yet. Create your first key above.
            </div>
          ) : (
            <div className="space-y-3">
              {keys.map((record) => {
                const status = getEffectiveStatus(record, clockNow);
                const isBusy = pendingActionId === record.id;
                const copyTag = `key-${record.id}`;
                const badgeClass =
                  status === 'active'
                    ? 'bg-[#e8faf0] text-[#008a50]'
                    : status === 'expired'
                      ? 'bg-[#fef3f2] text-[#d92d20]'
                      : 'bg-[#f2f3f5] text-[#555964]';

                return (
                  <div
                    key={record.id}
                    className="rounded-xl border border-[#ebedf0] bg-[#fafbfc] p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-[14px] font-bold text-[#161823] break-all">
                          {record.keyValue}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[12px] text-[#555964]">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span className="font-semibold text-[#161823]">
                            {formatRemaining(record.expiresAt, status, clockNow)}
                          </span>
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold capitalize shrink-0 ${badgeClass}`}
                      >
                        {status}
                      </span>
                    </div>

                    <div className="text-[11.5px] text-[#676b76] flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>Created: {formatDateTime(record.createdAt)}</span>
                      <span>Expires: {formatDateTime(record.expiresAt)}</span>
                    </div>

                    {/* Per-key Action Buttons */}
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleCopy(record.keyValue, copyTag)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#e5e7eb] text-[12.5px] font-semibold text-[#161823] hover:bg-[#f2f3f5] transition cursor-pointer"
                      >
                        {copiedId === copyTag ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#00a862]" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy Key</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleDisable(record)}
                        className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-white border border-[#e5e7eb] text-[12.5px] font-semibold text-[#161823] hover:bg-[#f2f3f5] transition cursor-pointer disabled:opacity-60"
                      >
                        {record.status === 'disabled' ? 'Enable' : 'Disable'}
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setExtendingId(extendingId === record.id ? null : record.id);
                          setExtendDuration('1h');
                        }}
                        className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-white border border-[#e5e7eb] text-[12.5px] font-semibold text-[#161823] hover:bg-[#f2f3f5] transition cursor-pointer disabled:opacity-60"
                      >
                        Extend
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setDeleteTarget(record)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#fecdca] text-[12.5px] font-semibold text-[#d92d20] hover:bg-[#fef3f2] transition cursor-pointer disabled:opacity-60 ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>

                    {/* Inline Extend Controls */}
                    {extendingId === record.id && (
                      <div className="mt-2 pt-2.5 border-t border-[#e5e7eb] flex flex-wrap items-center gap-2">
                        <select
                          value={extendDuration}
                          onChange={(e) =>
                            setExtendDuration(e.target.value as KeyDuration)
                          }
                          aria-label="Extend duration"
                          className="h-9 px-2.5 rounded-lg border border-[#e5e7eb] bg-white text-[13px] text-[#161823] focus:outline-none focus:border-[#676b76]"
                        >
                          {DURATION_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleExtendKey(record)}
                          className="h-9 px-3 rounded-lg bg-[#161823] text-white text-[12.5px] font-semibold hover:opacity-90 transition cursor-pointer disabled:opacity-60"
                        >
                          Apply
                        </button>
                        <button
                          type="button"
                          onClick={() => setExtendingId(null)}
                          className="h-9 px-2.5 rounded-lg text-[12.5px] font-semibold text-[#676b76] hover:bg-[#f2f3f5] transition cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="animate-modal bg-white w-full max-w-[340px] rounded-2xl p-5 shadow-xl text-center">
            <h3 className="text-[17px] font-bold text-[#161823]">Delete access key?</h3>
            <p className="text-[13.5px] text-[#555964] mt-2 leading-relaxed">
              This will permanently remove{' '}
              <span className="font-mono font-semibold text-[#161823] break-all">
                {deleteTarget.keyValue}
              </span>{' '}
              and immediately revoke any active session using it.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-10 rounded-xl border border-[#e5e7eb] text-[14px] font-semibold text-[#161823] hover:bg-[#f2f3f5] transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pendingActionId === deleteTarget.id}
                onClick={() => void confirmDeleteKey()}
                className="h-10 rounded-xl bg-[#d92d20] hover:bg-[#b42318] text-white text-[14px] font-semibold transition cursor-pointer disabled:opacity-60"
              >
                {pendingActionId === deleteTarget.id ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
