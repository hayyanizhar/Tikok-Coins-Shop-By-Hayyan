import { useCallback, useEffect, useRef, useState } from 'react';
import AccessGate from './components/AccessGate';
import AdminPanel from './components/AdminPanel';

interface CoinPackage {
  id: string;
  coins: number;
  price: number;
}

interface TikTokProfile {
  username: string;
  displayName: string;
  followerCount: number;
  verified: boolean;
  avatarUrl: string;
}

type SearchStatus = 'idle' | 'loading' | 'success' | 'error';

const RATE_PER_COIN = 36.2 / 3500; // ~$0.01034 per coin

const PACKAGES: CoinPackage[] = [
  { id: 'p1', coins: 30, price: 0.31 },
  { id: 'p2', coins: 350, price: 3.65 },
  { id: 'p3', coins: 700, price: 7.25 },
  { id: 'p4', coins: 1400, price: 14.49 },
  { id: 'p5', coins: 3500, price: 36.2 },
];

function formatFollowerCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0';
  if (count < 1000) return String(Math.floor(count));

  const formatWithSuffix = (value: number, suffix: string): string => {
    const rounded = Math.round(value * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}${suffix}`;
  };

  if (count < 1_000_000) {
    const k = Math.round((count / 1000) * 10) / 10;
    if (k >= 1000) return formatWithSuffix(count / 1_000_000, 'M');
    return formatWithSuffix(count / 1000, 'K');
  }
  if (count < 1_000_000_000) {
    const m = Math.round((count / 1_000_000) * 10) / 10;
    if (m >= 1000) return formatWithSuffix(count / 1_000_000_000, 'B');
    return formatWithSuffix(count / 1_000_000, 'M');
  }
  return formatWithSuffix(count / 1_000_000_000, 'B');
}

function generateOrderId(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'TT-';
  for (let i = 0; i < 9; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

function CoinIcon({ className = 'w-4 h-4 shrink-0' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="11" fill="#F9C933" />
      <circle cx="12" cy="12" r="8.5" stroke="#E5A910" strokeWidth="1.2" />
      <path
        d="M13.3 7.5h-1.6v6.2a1.4 1.4 0 1 1-1.1-1.36V10.8a3 3 0 1 0 2.7 2.98V10.2c.6.44 1.33.7 2.1.7V9.3c-.9 0-2.1-.65-2.1-1.8z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

function TikTokNoteIcon({ className = 'w-6 h-6 text-white' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z" />
    </svg>
  );
}

function ShieldCheckIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <polyline points="9 12 11 14 15 10" />
    </svg>
  );
}

function HelpCircleIcon({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9.5" />
      <path d="M9.5 9.5a2.5 2.5 0 0 1 4.9.8c0 1.7-2.4 2.2-2.4 3.7" />
      <circle cx="12" cy="17" r="0.6" fill="currentColor" />
    </svg>
  );
}

function ProfileAvatar({
  src,
  alt,
  sizeClass,
  sizePx,
  fallback,
}: {
  src: string;
  alt: string;
  sizeClass: string;
  sizePx: number;
  fallback: React.ReactNode;
}) {
  const isInlineDataUri = src.startsWith('data:image/');
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(isInlineDataUri);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setFailed(false);
    if (isInlineDataUri) {
      setLoaded(true);
      return;
    }
    const el = imgRef.current;
    setLoaded(Boolean(el && el.complete && el.naturalWidth > 0));
  }, [src, isInlineDataUri]);

  if (!src || failed) {
    return <>{fallback}</>;
  }

  return (
    <div
      className={`${sizeClass} relative rounded-full overflow-hidden border border-gray-200 bg-gray-100 shrink-0`}
    >
      {!isInlineDataUri && !loaded && (
        <div className="absolute inset-0 bg-gray-200" aria-hidden="true" />
      )}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        width={sizePx}
        height={sizePx}
        loading="eager"
        decoding={isInlineDataUri ? 'sync' : 'async'}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        className={`w-full h-full object-cover ${
          isInlineDataUri || loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  );
}

export default function App() {
  const [screen, setScreen] = useState<'gate' | 'admin' | 'app'>('gate');
  const [userToken, setUserToken] = useState<string | null>(null);
  const [userExpiresAt, setUserExpiresAt] = useState<number | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [gateError, setGateError] = useState('');
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const [view, setView] = useState<'main' | 'summary'>('main');
  const [balance, setBalance] = useState(0);
  const [selectedId, setSelectedId] = useState('p5');
  const [selectedCoins, setSelectedCoins] = useState(3500);
  const [selectedPrice, setSelectedPrice] = useState(36.2);
  const [isCustom, setIsCustom] = useState(false);

  const [usernameInput, setUsernameInput] = useState('');
  const [searchStatus, setSearchStatus] = useState<SearchStatus>('idle');
  const [searchError, setSearchError] = useState('');
  const [foundProfile, setFoundProfile] = useState<TikTokProfile | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const profileCacheRef = useRef<Map<string, TikTokProfile>>(new Map());
  const notFoundCacheRef = useRef<Map<string, number>>(new Map());
  const justPastedRef = useRef(false);

  const [orderId, setOrderId] = useState('TT-X54QRCJJV');
  const [paymentMethod, setPaymentMethod] = useState<'visa' | 'mastercard'>('mastercard');

  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customCoinsStr, setCustomCoinsStr] = useState('');

  const [processingModalOpen, setProcessingModalOpen] = useState(false);
  const [countdown, setCountdown] = useState(5);
  const countdownTimerRef = useRef<number | null>(null);

  const [successModalOpen, setSuccessModalOpen] = useState(false);
  const [infoModal, setInfoModal] = useState<{ title: string; body: string } | null>(null);

  useEffect(() => {
    return () => {
      if (countdownTimerRef.current !== null) {
        window.clearInterval(countdownTimerRef.current);
      }
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
      }
    };
  }, []);

  const lockDemo = useCallback((message = '') => {
    setUserToken(null);
    setUserExpiresAt(null);
    setGateError(message);
    setScreen('gate');
    setView('main');
    setProcessingModalOpen(false);
    setSuccessModalOpen(false);
    setCustomModalOpen(false);
    setInfoModal(null);
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }
  }, []);

  const handleUserExit = useCallback(async () => {
    const token = userToken;
    lockDemo('');
    if (token) {
      try {
        await fetch('/api/access/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Already locked locally.
      }
    }
  }, [lockDemo, userToken]);

  // Auto-lock the exact moment the active access key expires.
  useEffect(() => {
    if (screen !== 'app' || !userToken || userExpiresAt === null) return;
    const serverNow = Date.now() + serverOffsetMs;
    const remainingMs = userExpiresAt - serverNow;
    if (remainingMs <= 0) {
      lockDemo('Invalid or expired key');
      return;
    }
    // Cap timeout delay to prevent 32-bit signed integer overflow (~24.8 days).
    const delay = Math.min(remainingMs, 2_147_000_000);
    const timer = window.setTimeout(() => {
      if (Date.now() + serverOffsetMs >= userExpiresAt) {
        lockDemo('Invalid or expired key');
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [screen, userToken, userExpiresAt, serverOffsetMs, lockDemo]);

  // Re-validate session with the backend every 15s so disabled/deleted keys revoke live.
  useEffect(() => {
    if (screen !== 'app' || !userToken) return;
    const checkSession = async () => {
      try {
        const res = await fetch('/api/access/session', {
          headers: { Authorization: `Bearer ${userToken}` },
        });
        if (res.status === 401) {
          lockDemo('Invalid or expired key');
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as {
            expiresAt?: number | null;
            serverNow?: number;
          };
          if (typeof data.serverNow === 'number') {
            setServerOffsetMs(data.serverNow - Date.now());
          }
          if (data.expiresAt === null || typeof data.expiresAt === 'number') {
            setUserExpiresAt(data.expiresAt);
          }
        }
      } catch {
        // Keep current state on transient offline hiccup; next check retries.
      }
    };
    const interval = window.setInterval(() => {
      void checkSession();
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [screen, userToken, lockDemo]);

  const openInfoModal = (title: string, body: string) => {
    setInfoModal({ title, body });
  };

  const fetchProfileByUsername = useCallback(async (rawValue: string) => {
    const cleaned = rawValue.trim().replace(/^@+/, '');
    if (!cleaned) {
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
        searchAbortRef.current = null;
      }
      setFoundProfile(null);
      setSearchStatus('idle');
      setSearchError('');
      return;
    }

    const cacheKey = cleaned.toLowerCase();
    const cachedProfile = profileCacheRef.current.get(cacheKey);
    if (cachedProfile) {
      setSearchError('');
      setFoundProfile(cachedProfile);
      setSearchStatus('success');
      return;
    }

    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
    }
    const controller = new AbortController();
    searchAbortRef.current = controller;

    setSearchStatus('loading');
    setSearchError('');
    setFoundProfile(null);

    try {
      const headers: Record<string, string> = {};
      if (userToken) {
        headers.Authorization = `Bearer ${userToken}`;
      }
      const response = await fetch(
        `/api/tiktok-profile?username=${encodeURIComponent(cleaned)}`,
        { signal: controller.signal, headers },
      );

      let payload: Record<string, unknown> = {};
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        payload = {};
      }

      if (controller.signal.aborted) return;

      if (response.status === 401) {
        lockDemo('Invalid or expired key');
        return;
      }

      if (!response.ok) {
        setSearchStatus('error');
        if (response.status === 404) {
          notFoundCacheRef.current.set(cacheKey, Date.now() + 60_000);
          setSearchError('TikTok user not found.');
        } else if (typeof payload.error === 'string' && payload.error.trim()) {
          setSearchError(payload.error);
        } else {
          setSearchError(
            'TikTok profile service is temporarily unavailable. Please try again shortly.',
          );
        }
        return;
      }

      if (
        typeof payload.username !== 'string' ||
        typeof payload.displayName !== 'string' ||
        typeof payload.followerCount !== 'number'
      ) {
        setSearchStatus('error');
        setSearchError(
          'TikTok profile service returned an unexpected response. Please try again.',
        );
        return;
      }

      const profile: TikTokProfile = {
        username: payload.username,
        displayName: payload.displayName,
        followerCount: payload.followerCount,
        verified: Boolean(payload.verified),
        avatarUrl: typeof payload.avatarUrl === 'string' ? payload.avatarUrl : '',
      };

      // Preload remote HTTP fallback DPs immediately; inline data URIs are already loaded.
      if (profile.avatarUrl && !profile.avatarUrl.startsWith('data:')) {
        const preload = new Image();
        preload.src = profile.avatarUrl;
      }

      notFoundCacheRef.current.delete(cacheKey);
      profileCacheRef.current.set(cacheKey, profile);
      profileCacheRef.current.set(profile.username.toLowerCase(), profile);

      setFoundProfile(profile);
      setSearchStatus('success');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setSearchStatus('error');
      setSearchError(
        'Unable to reach TikTok profile service right now. Please try again shortly.',
      );
    }
  }, [userToken, lockDemo]);

  const handleUsernameChange = (value: string) => {
    setUsernameInput(value);

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    const wasPaste = justPastedRef.current;
    justPastedRef.current = false;

    const cleaned = value.trim().replace(/^@+/, '');
    if (!cleaned) {
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
        searchAbortRef.current = null;
      }
      setFoundProfile(null);
      setSearchStatus('idle');
      setSearchError('');
      return;
    }

    const cacheKey = cleaned.toLowerCase();
    const cachedProfile = profileCacheRef.current.get(cacheKey);
    if (cachedProfile) {
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
        searchAbortRef.current = null;
      }
      setSearchError('');
      setFoundProfile(cachedProfile);
      setSearchStatus('success');
      return;
    }

    const cachedNotFoundUntil = notFoundCacheRef.current.get(cacheKey);
    if (cachedNotFoundUntil && cachedNotFoundUntil > Date.now()) {
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
        searchAbortRef.current = null;
      }
      setFoundProfile(null);
      setSearchStatus('error');
      setSearchError('TikTok user not found.');
      return;
    }

    if (searchError) {
      setSearchError('');
    }
    if (foundProfile && cacheKey !== foundProfile.username.toLowerCase()) {
      setFoundProfile(null);
    }
    if (searchStatus !== 'idle') {
      setSearchStatus('idle');
    }

    if (wasPaste) {
      void fetchProfileByUsername(value);
      return;
    }

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void fetchProfileByUsername(value);
    }, 550);
  };

  const selectPackage = (pkg: CoinPackage) => {
    setSelectedId(pkg.id);
    setSelectedCoins(pkg.coins);
    setSelectedPrice(pkg.price);
    setIsCustom(false);
  };

  const openCustomModal = () => {
    setCustomCoinsStr(isCustom ? String(selectedCoins) : '');
    setCustomModalOpen(true);
  };

  const closeCustomModal = () => {
    setCustomModalOpen(false);
  };

  const keypadInput = (val: string) => {
    setCustomCoinsStr((prev) => {
      if (prev === '' && (val === '0' || val === '000')) return prev;
      const next = prev + val;
      if (parseInt(next, 10) > 2500000) return prev;
      return next;
    });
  };

  const keypadBackspace = () => {
    setCustomCoinsStr((prev) => prev.slice(0, -1));
  };

  const goToOrderSummary = () => {
    setOrderId(generateOrderId());
    setView('summary');
    window.scrollTo(0, 0);
  };

  const goBackToMain = () => {
    setView('main');
    window.scrollTo(0, 0);
  };

  const applyCustomAmount = () => {
    const coins = parseInt(customCoinsStr, 10);
    if (Number.isNaN(coins) || coins <= 0) return;
    setIsCustom(true);
    setSelectedId('custom');
    setSelectedCoins(coins);
    setSelectedPrice(parseFloat((coins * RATE_PER_COIN).toFixed(2)));
    setCustomModalOpen(false);
    goToOrderSummary();
  };

  const processSimulatedPayment = () => {
    let secondsLeft = 5;
    setCountdown(secondsLeft);
    setProcessingModalOpen(true);

    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
    }

    countdownTimerRef.current = window.setInterval(() => {
      secondsLeft -= 1;
      if (secondsLeft > 0) {
        setCountdown(secondsLeft);
      } else {
        if (countdownTimerRef.current !== null) {
          window.clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
        setProcessingModalOpen(false);
        setBalance((prev) => prev + selectedCoins);
        setSuccessModalOpen(true);
      }
    }, 1000);
  };

  const finishOrderAndReturn = () => {
    setSuccessModalOpen(false);
    goBackToMain();
  };

  const customCoins = customCoinsStr ? parseInt(customCoinsStr, 10) : 0;
  const customPricePreview = customCoins * RATE_PER_COIN;

  const summaryName = foundProfile
    ? foundProfile.displayName
    : usernameInput.trim() || 'User';

  if (screen === 'admin') {
    return (
      <AdminPanel
        adminToken={adminToken}
        onAdminLogin={(token) => setAdminToken(token)}
        onAdminLogout={() => setAdminToken(null)}
        onBack={() => setScreen(userToken ? 'app' : 'gate')}
      />
    );
  }

  if (screen === 'gate' || !userToken) {
    return (
      <AccessGate
        initialError={gateError}
        onUnlock={(token, expiresAt, serverNow) => {
          setServerOffsetMs(serverNow - Date.now());
          setUserToken(token);
          setUserExpiresAt(expiresAt);
          setGateError('');
          setScreen('app');
        }}
        onOpenAdmin={() => {
          setGateError('');
          setScreen('admin');
        }}
      />
    );
  }

  return (
    <div className="font-sans antialiased min-h-screen flex flex-col touch-manipulation">
      {/* VIEW 1: MAIN "GET COINS" RECHARGE VIEW */}
      {view === 'main' && (
        <div className="view-panel flex-1 flex flex-col min-h-0">
          {/* Sticky Top Header */}
          <header className="sticky top-0 z-30 bg-white border-b border-gray-100 h-14 flex items-center justify-center relative px-4">
            <h1 className="text-[17px] font-bold text-[#161823]">Get Coins</h1>
            <div className="absolute right-3 sm:right-5 flex items-center gap-1 sm:gap-2">
              <button
                type="button"
                onClick={() =>
                  openInfoModal(
                    'Menu',
                    'This is an interactive UI prototype. Use the Recharge cards to test live price calculation and the simulated Order Summary checkout flow.',
                  )
                }
                className="p-2 rounded-full hover:bg-gray-100 transition"
                aria-label="More options"
                title="More options"
              >
                <svg className="w-5 h-5 text-[#161823]" viewBox="0 0 24 24" fill="currentColor">
                  <circle cx="5" cy="12" r="2" />
                  <circle cx="12" cy="12" r="2" />
                  <circle cx="19" cy="12" r="2" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() =>
                  openInfoModal(
                    'Help & FAQ',
                    'Coins are virtual items used in this demo. Select any preset package or tap Custom to calculate a price at approximately $0.01034 per coin.',
                  )
                }
                className="p-2 rounded-full hover:bg-gray-100 transition"
                aria-label="Help"
                title="Help"
              >
                <HelpCircleIcon className="w-5 h-5 text-[#161823]" />
              </button>
              <button
                type="button"
                onClick={() => void handleUserExit()}
                className="p-2 rounded-full hover:bg-gray-100 transition cursor-pointer"
                aria-label="Exit"
                title="Lock demo"
              >
                <svg
                  className="w-5 h-5 text-[#161823]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <polyline points="16 17 21 12 16 7" />
                  <line x1="21" y1="12" x2="9" y2="12" />
                </svg>
              </button>
            </div>
          </header>

          {/* Main Content Container */}
          <main className="flex-1 w-full max-w-[540px] mx-auto px-3 sm:px-0 pt-3 pb-40 space-y-3">
            {/* Card 1: Account / Recharge Balance Card */}
            <section className="bg-white rounded-xl p-4 sm:p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] border border-gray-100">
              <div className="flex items-center gap-3.5 mb-4">
                <div className="w-12 h-12 rounded-full bg-black flex items-center justify-center shrink-0">
                  <TikTokNoteIcon className="w-6 h-6 text-white" />
                </div>
                <div>
                  <h2 className="text-[17px] font-bold text-[#161823] leading-tight">
                    Recharge
                  </h2>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <CoinIcon />
                    <span className="text-[15px] font-medium text-gray-500">
                      {balance.toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>

              {/* Username Input (auto-lookup as you type) */}
              <div className="relative">
                <input
                  id="usernameInput"
                  type="text"
                  value={usernameInput}
                  onPaste={() => {
                    justPastedRef.current = true;
                  }}
                  onChange={(e) => handleUsernameChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (debounceTimerRef.current !== null) {
                        window.clearTimeout(debounceTimerRef.current);
                        debounceTimerRef.current = null;
                      }
                      void fetchProfileByUsername(usernameInput);
                    }
                  }}
                  placeholder="Enter username"
                  autoComplete="off"
                  className={`w-full h-11 pl-3.5 rounded-lg border border-[#ffccd5] bg-white text-[15px] text-[#161823] placeholder-gray-400 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/10 transition ${
                    searchStatus === 'loading' ? 'pr-10' : 'pr-3.5'
                  }`}
                />
                {searchStatus === 'loading' && (
                  <svg
                    aria-hidden="true"
                    className="w-4 h-4 animate-spin text-brand absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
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
              </div>

              {/* Loading State */}
              {searchStatus === 'loading' && (
                <div className="mt-3 p-3 rounded-lg border border-gray-100 bg-[#f8f8f8] flex items-center gap-3">
                  <div className="relative flex items-center justify-center w-11 h-11 shrink-0 rounded-full bg-white border border-gray-200">
                    <span className="dot-pink absolute left-1.5 w-2.5 h-2.5 rounded-full bg-[#fe2c55]" />
                    <span className="dot-cyan absolute right-1.5 w-2.5 h-2.5 rounded-full bg-[#25f4ee]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[14px] font-semibold text-[#161823]">
                      Looking up TikTok profile...
                    </div>
                    <div className="text-[12px] text-gray-500 mt-0.5">
                      Fetching public profile details
                    </div>
                  </div>
                </div>
              )}

              {/* Found Profile Card */}
              {searchStatus === 'success' && foundProfile && (
                <div className="mt-3 p-3 rounded-lg border border-gray-100 bg-[#f8f8f8] flex items-center gap-3">
                  <ProfileAvatar
                    src={foundProfile.avatarUrl}
                    alt={`${foundProfile.displayName} avatar`}
                    sizeClass="w-11 h-11"
                    sizePx={44}
                    fallback={
                      <div className="w-11 h-11 rounded-full bg-black flex items-center justify-center shrink-0">
                        <TikTokNoteIcon className="w-5 h-5 text-white" />
                      </div>
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="text-[15px] font-bold text-[#161823] truncate">
                        {foundProfile.displayName}
                      </span>
                      {foundProfile.verified && (
                        <svg
                          className="w-4 h-4 text-[#20D5EC] shrink-0"
                          viewBox="0 0 24 24"
                          fill="currentColor"
                          aria-label="Verified"
                        >
                          <circle cx="12" cy="12" r="10" />
                          <path
                            d="M8.5 12.3l2.3 2.3 4.8-4.8"
                            fill="none"
                            stroke="#fff"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      )}
                    </div>
                    <div className="text-[13px] text-gray-500 flex items-center gap-1.5 flex-wrap">
                      <span className="truncate">@{foundProfile.username}</span>
                      <span className="text-gray-300">•</span>
                      <span className="font-semibold text-[#161823]">
                        {formatFollowerCount(foundProfile.followerCount)} followers
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Error / Not Found Message */}
              {searchStatus === 'error' && searchError && (
                <div
                  role="alert"
                  className="mt-3 px-3 py-2.5 rounded-lg bg-[#fff1f3] border border-[#ffccd5] text-[13px] font-medium text-[#d91e43]"
                >
                  {searchError}
                </div>
              )}
            </section>

            {/* Card 2: Recharge Packages Grid */}
            <section className="bg-white rounded-xl p-4 sm:p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] border border-gray-100">
              <div className="mb-3.5">
                <h2 className="text-[16px] font-bold text-[#161823]">Recharge</h2>
                <div className="flex items-center gap-1 mt-0.5 text-[12.5px] font-medium text-brand">
                  <span>Save around 25% with a lower third-party service fee.</span>
                  <button
                    type="button"
                    onClick={() =>
                      openInfoModal(
                        'Service Fee Savings',
                        'Third-party web recharges often avoid app store commissions, which is illustrated by the ~25% savings message in this demo.',
                      )
                    }
                    className="hover:opacity-80 transition shrink-0"
                    aria-label="Service fee info"
                  >
                    <HelpCircleIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                {PACKAGES.map((pkg) => {
                  const isSelected = selectedId === pkg.id && !isCustom;
                  const priceLabel =
                    pkg.price === 36.2 ? '$36.2' : `$${pkg.price.toFixed(2)}`;
                  return (
                    <button
                      key={pkg.id}
                      type="button"
                      onClick={() => selectPackage(pkg)}
                      className={`flex flex-col items-center justify-center py-4 px-2 rounded-xl border transition select-none ${
                        isSelected
                          ? 'bg-white border-brand ring-1 ring-brand shadow-sm'
                          : 'bg-[#f8f8f8] border-transparent hover:bg-gray-100'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <CoinIcon />
                        <span className="text-[16px] sm:text-[17px] font-bold text-[#161823]">
                          {pkg.coins}
                        </span>
                      </div>
                      <span className="text-[12px] text-gray-500 mt-1 font-medium">
                        {priceLabel}
                      </span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={openCustomModal}
                  className={`flex flex-col items-center justify-center py-4 px-2 rounded-xl border transition select-none ${
                    isCustom
                      ? 'bg-white border-brand ring-1 ring-brand shadow-sm'
                      : 'bg-[#f8f8f8] border-transparent hover:bg-gray-100'
                  }`}
                >
                  {isCustom ? (
                    <>
                      <div className="flex items-center gap-1.5">
                        <CoinIcon />
                        <span className="text-[15px] sm:text-[16px] font-bold text-[#161823]">
                          {selectedCoins.toLocaleString()}
                        </span>
                      </div>
                      <span className="text-[12px] text-gray-500 mt-1 font-medium">
                        ${selectedPrice.toFixed(2)}
                      </span>
                    </>
                  ) : (
                    <span className="text-[15px] sm:text-[16px] font-bold text-[#161823]">
                      Custom
                    </span>
                  )}
                </button>
              </div>
            </section>

            {/* Card 3: Invite & Get Rewards */}
            <button
              type="button"
              onClick={() =>
                openInfoModal(
                  'Invite & Get Rewards',
                  'Share your referral link with friends to earn bonus demo rewards when they complete their first simulated recharge.',
                )
              }
              className="w-full text-left bg-white rounded-xl p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] border border-gray-100 flex items-center justify-between hover:bg-gray-50/70 transition"
            >
              <div className="flex items-center gap-3.5">
                <div className="relative w-11 h-11 rounded-full bg-[#fff5e6] flex items-center justify-center shrink-0">
                  <span className="text-xl leading-none">👏</span>
                  <span className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-white flex items-center justify-center shadow-sm">
                    <CoinIcon className="w-4 h-4" />
                  </span>
                </div>
                <div>
                  <div className="text-[15px] font-bold text-[#161823]">
                    Invite &amp; Get Rewards
                  </div>
                  <div className="text-[13px] text-gray-500 mt-0.5">
                    Check out this new feature!
                  </div>
                </div>
              </div>
              <svg
                className="w-5 h-5 text-gray-300 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>

            {/* Card 4: Add to Desktop */}
            <button
              type="button"
              onClick={() =>
                openInfoModal(
                  'Add to Desktop',
                  'In a supported browser, use "Add to Home Screen" or "Install App" from your browser menu to pin this page for one-click access.',
                )
              }
              className="w-full text-left bg-white rounded-xl p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] border border-gray-100 flex items-center gap-3.5 hover:bg-gray-50/70 transition"
            >
              <div className="w-11 h-11 rounded-xl bg-[#76a9ff] flex items-center justify-center shrink-0 shadow-sm">
                <div className="w-7 h-7 rounded-md bg-white flex items-center justify-center">
                  <TikTokNoteIcon className="w-4 h-4 text-[#76a9ff]" />
                </div>
              </div>
              <p className="text-[14px] font-medium text-[#161823] leading-snug">
                Add this page to the mobile desktop for easy access with just one click
              </p>
            </button>

            {/* Faint Centered Watermark Logo */}
            <div className="py-10 flex items-center justify-center gap-1.5 text-gray-300 select-none">
              <TikTokNoteIcon className="w-5 h-5" />
              <span className="text-[19px] font-extrabold tracking-tight">TikTok</span>
            </div>
          </main>

          {/* Sticky Bottom Footer Bar */}
          <footer className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 z-30 shadow-[0_-4px_16px_rgba(0,0,0,0.04)]">
            <div className="w-full max-w-[540px] mx-auto px-4 py-3 space-y-2.5">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-gray-500 font-medium">Special offer</span>
                <button
                  type="button"
                  onClick={() =>
                    openInfoModal(
                      '5% Cash Back Offer',
                      'Demo promotion: Unlocking cash back gives simulated reward credits on eligible packages in a real app. No real funds are charged here.',
                    )
                  }
                  className="text-brand font-semibold hover:opacity-80 transition flex items-center gap-0.5"
                >
                  Unlock 5% cash back
                  <svg
                    className="w-3.5 h-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              </div>

              {/* Payment Method Badges */}
              <div className="flex justify-center">
                <div className="inline-flex items-center gap-1.5 border border-gray-200 rounded-md px-2 py-1 bg-white">
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-black italic text-[#1A1F71] bg-gray-50 border border-gray-100 leading-none">
                    VISA
                  </span>
                  <span className="inline-flex items-center px-1 py-0.5 rounded bg-gray-50 border border-gray-100">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#EB001B]" />
                    <span className="w-2.5 h-2.5 rounded-full bg-[#F79E1B] -ml-1 opacity-90" />
                  </span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold text-[#0070BA] bg-gray-50 border border-gray-100 leading-none">
                    P
                  </span>
                  <span className="px-1 py-0.5 rounded text-[8px] font-extrabold text-[#006FCF] bg-gray-50 border border-gray-100 leading-none">
                    AMEX
                  </span>
                  <span className="px-1 py-0.5 rounded text-[8px] font-bold text-[#161823] bg-gray-50 border border-gray-100 leading-none">
                    JCB
                  </span>
                </div>
              </div>

              {/* Primary Recharge Button */}
              <button
                type="button"
                onClick={goToOrderSummary}
                className="w-full h-11 rounded-md bg-brand hover:bg-brand-hover active:scale-[0.99] text-white font-bold text-[15px] transition shadow-sm flex items-center justify-center gap-1.5"
              >
                <span>Recharge</span>
                <span className="opacity-90">•</span>
                <span>${selectedPrice.toFixed(2)}</span>
              </button>
            </div>
          </footer>
        </div>
      )}

      {/* VIEW 2: ORDER SUMMARY CHECKOUT VIEW */}
      {view === 'summary' && (
        <div className="view-panel flex-1 flex flex-col min-h-screen bg-white">
          <header className="sticky top-0 z-30 bg-white border-b border-gray-100 h-14 flex items-center justify-center relative px-4">
            <button
              type="button"
              onClick={goBackToMain}
              className="absolute left-3 p-2 rounded-full hover:bg-gray-100 transition"
              aria-label="Back"
            >
              <svg
                className="w-6 h-6 text-[#161823]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
            <h1 className="text-[17px] font-bold text-[#161823]">Order summary</h1>
          </header>

          {/* Sub-header: Order ID */}
          <div className="w-full max-w-[540px] mx-auto px-4 py-3 flex items-center justify-between text-[12px] tracking-wide border-b border-gray-100">
            <span className="font-semibold text-gray-500 uppercase">Order ID</span>
            <span className="font-mono font-semibold text-[#161823]">{orderId}</span>
          </div>

          {/* Secure Payment Banner */}
          <div className="w-full bg-secure-bg py-2.5 px-4 flex items-center justify-center gap-1.5 text-secure-text text-[13px] font-semibold">
            <ShieldCheckIcon className="w-4 h-4" />
            <span>Secure payment</span>
          </div>

          {/* Scrollable Order Details */}
          <main className="flex-1 w-full max-w-[540px] mx-auto px-4 py-5 pb-44">
            {/* Account Section */}
            <div className="pb-5 border-b border-gray-100">
              <div className="text-[13px] font-medium text-gray-500 mb-3">Account</div>
              <div className="flex items-center gap-3 mb-3.5">
                <ProfileAvatar
                  src={foundProfile?.avatarUrl ?? ''}
                  alt={`${summaryName} avatar`}
                  sizeClass="w-9 h-9"
                  sizePx={36}
                  fallback={
                    <div className="w-9 h-9 rounded-full bg-gray-200 flex items-center justify-center text-gray-400 shrink-0">
                      <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 12c2.7 0 4.8-2.1 4.8-4.8S14.7 2.4 12 2.4 7.2 4.5 7.2 7.2 9.3 12 12 12zm0 2.4c-3.2 0-9.6 1.6-9.6 4.8v2.4h19.2v-2.4c0-3.2-6.4-4.8-9.6-4.8z" />
                      </svg>
                    </div>
                  }
                />
                <div className="min-w-0">
                  <div className="text-[16px] font-bold text-[#161823] truncate">
                    {summaryName}
                  </div>
                  {foundProfile && (
                    <div className="text-[12.5px] text-gray-500 truncate">
                      @{foundProfile.username} •{' '}
                      {formatFollowerCount(foundProfile.followerCount)} followers
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-[14px] text-gray-600">
                <span>Purchase of</span>
                <CoinIcon />
                <span className="font-bold text-[#161823]">
                  {selectedCoins.toLocaleString()} Coins
                </span>
              </div>
            </div>

            {/* Payment Method Section */}
            <div className="pt-5">
              <div className="flex items-center justify-between mb-4">
                <span className="text-[14px] font-medium text-gray-500">
                  Payment method
                </span>
                <button
                  type="button"
                  onClick={() =>
                    openInfoModal(
                      'More Payment Methods',
                      'In this demo prototype, two mock cards are pre-loaded for testing. No actual payment details are collected or sent anywhere.',
                    )
                  }
                  className="text-[13px] font-medium text-gray-500 hover:text-[#161823] flex items-center gap-0.5 transition"
                >
                  View more methods
                  <svg
                    className="w-4 h-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              </div>

              <div className="space-y-3">
                <label className="flex items-center justify-between p-3.5 rounded-xl border border-gray-100 hover:bg-gray-50 cursor-pointer transition">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-7 rounded border border-gray-200 bg-white flex items-center justify-center">
                      <span className="text-[11px] font-black italic text-[#1A1F71]">
                        VISA
                      </span>
                    </div>
                    <span className="text-[15px] font-medium text-[#161823] tracking-wider">
                      **** 3255
                    </span>
                  </div>
                  <input
                    type="radio"
                    name="paymentMethod"
                    value="visa"
                    checked={paymentMethod === 'visa'}
                    onChange={() => setPaymentMethod('visa')}
                    className="custom-radio"
                  />
                </label>

                <label className="flex items-center justify-between p-3.5 rounded-xl border border-gray-100 hover:bg-gray-50 cursor-pointer transition">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-7 rounded border border-gray-200 bg-white flex items-center justify-center">
                      <span className="w-4 h-4 rounded-full bg-[#EB001B]" />
                      <span className="w-4 h-4 rounded-full bg-[#F79E1B] -ml-1.5 opacity-90" />
                    </div>
                    <span className="text-[15px] font-medium text-[#161823] tracking-wider">
                      **** 4218
                    </span>
                  </div>
                  <input
                    type="radio"
                    name="paymentMethod"
                    value="mastercard"
                    checked={paymentMethod === 'mastercard'}
                    onChange={() => setPaymentMethod('mastercard')}
                    className="custom-radio"
                  />
                </label>
              </div>
            </div>
          </main>

          {/* Sticky Bottom Checkout Area */}
          <footer className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-100 z-30 shadow-[0_-4px_16px_rgba(0,0,0,0.04)]">
            <div className="w-full max-w-[540px] mx-auto px-4 py-4 space-y-3">
              <p className="text-[11.5px] text-gray-500 leading-relaxed">
                By tapping <strong className="text-[#161823]">Pay</strong>, you agree to our{' '}
                <strong className="text-[#161823]">Virtual Items Policy</strong>. By using
                any amount of Coins within 14 days after the purchase, you acknowledge this
                is a visual demo with no real charge.
              </p>
              <div className="flex items-center justify-between">
                <span className="text-[16px] font-bold text-[#161823]">Total</span>
                <span className="text-[22px] font-extrabold text-[#161823]">
                  $ {selectedPrice.toFixed(2)}
                </span>
              </div>
              <button
                type="button"
                onClick={processSimulatedPayment}
                className="w-full h-12 rounded-md bg-brand hover:bg-brand-hover active:scale-[0.99] text-white font-bold text-[16px] transition shadow-sm flex items-center justify-center gap-2"
              >
                <ShieldCheckIcon className="w-5 h-5" />
                <span>Pay now</span>
              </button>
            </div>
          </footer>
        </div>
      )}

      {/* Custom Coin Amount Modal */}
      {customModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center sm:p-4">
          <div className="animate-modal bg-white w-full sm:max-w-[440px] rounded-t-2xl sm:rounded-2xl overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <button
                type="button"
                onClick={() =>
                  openInfoModal(
                    'Custom Recharge',
                    'Use the keypad to enter any custom coin amount between 30 and 2,500,000.',
                  )
                }
                className="p-1 rounded-full hover:bg-gray-100 text-[#161823] transition"
                aria-label="Help"
              >
                <HelpCircleIcon className="w-5 h-5" />
              </button>
              <h3 className="text-[17px] font-bold text-[#161823]">Custom</h3>
              <button
                type="button"
                onClick={closeCustomModal}
                className="p-1 rounded-full hover:bg-gray-100 text-[#161823] transition"
                aria-label="Close"
              >
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            <div className="px-5 pt-4 pb-3">
              <div className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#161823] mb-2">
                <span>Number of Coins</span>
                <svg
                  className="w-3.5 h-3.5 text-gray-600"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </div>
              <div className="w-full h-14 px-4 rounded-xl border border-gray-200 bg-white flex items-center gap-2.5">
                <CoinIcon className="w-5 h-5 shrink-0" />
                <span
                  className={`text-[24px] font-bold tracking-tight truncate ${
                    customCoins === 0 ? 'text-gray-400' : 'text-[#161823]'
                  }`}
                >
                  {customCoins === 0 ? '0' : customCoins.toLocaleString()}
                </span>
              </div>
            </div>

            {/* Numeric Keypad (4x3 grid) */}
            <div className="bg-[#f8f8f8] grid grid-cols-4 gap-px border-y border-gray-200 select-none">
              {['1', '2', '3'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  onClick={() => keypadInput(digit)}
                  className="bg-white hover:bg-gray-50 active:bg-gray-100 h-14 text-[20px] font-semibold text-[#161823] transition"
                >
                  {digit}
                </button>
              ))}
              <button
                type="button"
                onClick={keypadBackspace}
                className="bg-white hover:bg-gray-50 active:bg-gray-100 h-14 flex items-center justify-center text-[#161823] transition"
                aria-label="Backspace"
              >
                <svg
                  className="w-6 h-6"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 6H9l-6 6 6 6h12a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1z" />
                  <line x1="17" y1="10" x2="13" y2="14" />
                  <line x1="13" y1="10" x2="17" y2="14" />
                </svg>
              </button>

              {['4', '5', '6', '000', '7', '8', '9', '0'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  onClick={() => keypadInput(digit)}
                  className={`bg-white hover:bg-gray-50 active:bg-gray-100 h-14 font-semibold text-[#161823] transition ${
                    digit === '000' ? 'text-[18px]' : 'text-[20px]'
                  }`}
                >
                  {digit}
                </button>
              ))}
            </div>

            <div className="px-5 py-4 bg-white space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[15px] font-medium text-[#161823]">Total</span>
                <span className="text-[18px] font-bold text-[#161823]">
                  {customCoins === 0 ? '$ 0' : `$ ${customPricePreview.toFixed(2)}`}
                </span>
              </div>
              <button
                type="button"
                onClick={applyCustomAmount}
                disabled={customCoins === 0}
                className={`w-full h-11 rounded-md text-white font-bold text-[15px] transition ${
                  customCoins === 0
                    ? 'bg-[#ff99ad] cursor-not-allowed'
                    : 'bg-brand hover:bg-brand-hover active:scale-[0.99] cursor-pointer'
                }`}
              >
                Recharge
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Processing Your Payment Modal */}
      {processingModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="animate-modal bg-white w-full max-w-[380px] min-h-[380px] rounded-2xl p-8 flex flex-col items-center justify-center text-center shadow-2xl">
            <div className="relative flex items-center justify-center h-8 mb-6 w-12">
              <span className="dot-pink absolute left-2 w-4 h-4 rounded-full bg-[#fe2c55]" />
              <span className="dot-cyan absolute right-2 w-4 h-4 rounded-full bg-[#25f4ee]" />
            </div>
            <h3 className="text-[20px] font-bold text-[#161823]">
              Processing your payment
            </h3>
            <p className="text-[14px] text-gray-500 mt-2">
              This could take a few seconds
            </p>
            <div className="text-[15px] font-medium text-gray-500 mt-5 font-mono">
              {`00:0${countdown}`}
            </div>
          </div>
        </div>
      )}

      {/* Purchase Completed Modal */}
      {successModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="animate-modal bg-white w-full max-w-[380px] min-h-[380px] rounded-2xl p-6 flex flex-col justify-between shadow-2xl relative">
            <div className="flex justify-start">
              <button
                type="button"
                onClick={finishOrderAndReturn}
                className="p-1.5 -ml-1.5 rounded-full hover:bg-gray-100 text-[#161823] transition"
                aria-label="Close"
              >
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
            <div className="flex flex-col items-center text-center px-2 my-6">
              <div className="w-16 h-16 rounded-full bg-[#00c875] text-white flex items-center justify-center mb-5 shadow-sm">
                <svg
                  className="w-9 h-9"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </div>
              <h3 className="text-[21px] font-bold text-[#161823]">
                Purchase completed
              </h3>
              <p className="text-[14px] text-gray-500 mt-2.5 leading-relaxed">
                You recharged {selectedCoins} Coins. You can use Coins to send virtual
                Gifts.
              </p>
            </div>
            <button
              type="button"
              onClick={finishOrderAndReturn}
              className="w-full h-11 rounded-md bg-brand hover:bg-brand-hover active:scale-[0.99] text-white font-bold text-[15px] transition"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Reusable Info Modal */}
      {infoModal && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="animate-modal bg-white w-full max-w-xs sm:max-w-sm rounded-2xl p-5 shadow-xl">
            <h3 className="text-[16px] font-bold text-[#161823] mb-2">
              {infoModal.title}
            </h3>
            <p className="text-[14px] text-gray-600 leading-relaxed mb-5">
              {infoModal.body}
            </p>
            <button
              type="button"
              onClick={() => setInfoModal(null)}
              className="w-full h-10 rounded-lg bg-[#161823] hover:opacity-90 text-white font-semibold text-[14px] transition"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
