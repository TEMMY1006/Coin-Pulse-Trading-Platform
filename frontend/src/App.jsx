
import React, {
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";

import {
  BrowserRouter,
  Routes,
  Route,
  NavLink,
  Navigate,
  useNavigate,
  useLocation
} from "react-router-dom";

import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  BarChart3,
  Bell,
  CandlestickChart,
  ChevronDown,
  CircleHelp,
  Clock3,
  CreditCard,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  ShieldCheck,
  TrendingUp,
  User,
  Users,
  Wallet,
  X
} from "lucide-react";

import {
  createChart,
  CandlestickSeries
} from "lightweight-charts";

import {
  AccessGate,
  AccessAdmin,
  AccessPending
} from "./Subscription";

import "./index.css";

// ==================================================
// CONFIGURATION
// ==================================================

const API_URL =
  import.meta.env.VITE_API_URL || "http://localhost:5000/api";

const TOKEN_KEY = "coinPulseToken";

const markets = [
  { symbol: "BTC/USD", name: "Bitcoin", category: "Crypto" },
  { symbol: "ETH/USD", name: "Ethereum", category: "Crypto" },
  { symbol: "EUR/USD", name: "EUR/USD", category: "Forex" },
  { symbol: "GBP/USD", name: "GBP/USD", category: "Forex" },
  { symbol: "USD/JPY", name: "USD/JPY", category: "Forex" },
  { symbol: "XAU/USD", name: "Gold", category: "Commodity" }
];

const timeframeIntervals = {
  "1M": "1min",
  "5M": "5min",
  "15M": "15min",
  "1H": "1h",
  "4H": "4h",
  "1D": "1day"
};

const money = (value) =>
  "$" +
  Number(value || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

const getUserName = (user) =>
  user?.full_name ||
  user?.fullName ||
  user?.name ||
  "CoinPulse User";

async function apiRequest(endpoint, options = {}) {
  const token = sessionStorage.getItem(TOKEN_KEY);

  const response = await fetch(`${API_URL}${endpoint}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.message || data.error || "Request failed");
  }

  return data;
}

function getPayload(data, key) {
  return data?.[key] ?? data?.data?.[key] ?? data?.data ?? data;
}

// ==================================================
// SHARED COMPONENTS
// ==================================================

function PageTitle({ title, description, action }) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}

function StatCard({ label, value, icon: Icon, detail }) {
  return (
    <div className="stat-card">
      <div className="stat-card-top">
        <span>{label}</span>
        <span className="stat-icon">
          <Icon size={19} />
        </span>
      </div>
      <h2>{value}</h2>
      <small>{detail}</small>
    </div>
  );
}

function Loading() {
  return <div className="loading-state">Loading CoinPulse...</div>;
}

// ==================================================
// AUTHENTICATION
// ==================================================

function AuthPage({ onAuthenticated }) {
  const navigate = useNavigate();
  const location = useLocation();

  const [mode, setMode] = useState(
    location.pathname === "/register" ? "register" : "login"
  );

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setMode(location.pathname === "/register" ? "register" : "login");
  }, [location.pathname]);

  function changeMode(nextMode) {
    setMode(nextMode);
    setError("");
    navigate(nextMode === "register" ? "/register" : "/login");
  }

  async function handleSubmit(event) {
    event.preventDefault();

    setLoading(true);
    setError("");

    try {
      const isRegistering = mode === "register";

      const endpoint = isRegistering
        ? "/auth/register"
        : "/auth/login";

      const payload = isRegistering
        ? {
            full_name: fullName.trim(),
            fullName: fullName.trim(),
            name: fullName.trim(),
            email,
            password
          }
        : { email, password };

      const result = await apiRequest(endpoint, {
        method: "POST",
        body: JSON.stringify(payload)
      });

      const token =
        result.token ||
        result.accessToken ||
        result.data?.token;

      if (!token) {
        throw new Error("The server did not return a login token.");
      }

      sessionStorage.setItem(TOKEN_KEY, token);

      await onAuthenticated();

      if (isRegistering) {
        // Every newly registered account goes to approval.
        navigate("/access-pending", { replace: true });
      } else {
        // Existing users are checked before entering the website.
        const access = await apiRequest("/subscription");

        const currentUser =
          result.user ||
          result.data?.user ||
          result.data ||
          {};

        if (
          currentUser.role === "admin" ||
          access?.status === "active"
        ) {
          navigate("/dashboard", { replace: true });
        } else {
          navigate("/access-pending", { replace: true });
        }
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-brand">
        <div className="brand-mark">
          <Activity size={24} />
        </div>
        <span>COIN<span>PULSE</span></span>
      </div>

      <div className="auth-card">
        <div className="auth-heading">
          <span className="eyebrow">WELCOME TO COINPULSE</span>

          <h1>
            {mode === "register"
              ? "Create your account"
              : "Welcome back"}
          </h1>

          <p>
            {mode === "register"
              ? "Create an account to request access to the paper-trading simulator."
              : "Sign in to check your CoinPulse account access."}
          </p>
        </div>

        <form onSubmit={handleSubmit}>
          {mode === "register" && (
            <label className="form-field">
              Full name
              <input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Enter your full name"
                required
                maxLength={150}
              />
            </label>
          )}

          <label className="form-field">
            Email address
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Enter your email"
              required
            />
          </label>

          <label className="form-field">
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              required
              minLength={8}
            />
          </label>

          {error && <div className="error-message">{error}</div>}

          <button className="primary-button auth-submit" disabled={loading}>
            {loading
              ? "Please wait..."
              : mode === "register"
                ? "Create account"
                : "Sign in"}
          </button>
        </form>

        <div className="auth-switch">
          {mode === "register"
            ? "Already have an account?"
            : "Don't have an account?"}

          <button
            type="button"
            onClick={() =>
              changeMode(mode === "register" ? "login" : "register")
            }
          >
            {mode === "register" ? "Sign in" : "Create account"}
          </button>
        </div>

        <div className="auth-notice">
          <ShieldCheck size={16} />
          CoinPulse is an educational paper-trading simulator.
        </div>
      </div>
    </div>
  );
}

// ==================================================
// SIDEBAR
// ==================================================

function Sidebar({ user, onLogout, mobileOpen, closeMobile }) {
  const links = [
    { to: "/dashboard", label: "Overview", icon: LayoutDashboard },
    { to: "/trading", label: "Trading", icon: CandlestickChart },
    { to: "/markets", label: "Markets", icon: BarChart3 },
    { to: "/wallet", label: "Wallet", icon: Wallet },
    { to: "/transactions", label: "Transactions", icon: CreditCard },
    { to: "/profile", label: "My Profile", icon: User }
  ];

  const fullName = getUserName(user);

  return (
    <>
      {mobileOpen && (
        <div className="sidebar-overlay" onClick={closeMobile} />
      )}

      <aside className={`sidebar ${mobileOpen ? "sidebar-open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">
            <Activity size={22} />
          </div>

          <span>COIN<span>PULSE</span></span>

          <button className="mobile-close" onClick={closeMobile}>
            <X size={20} />
          </button>
        </div>

        <div className="sidebar-label">WORKSPACE</div>

        <nav className="sidebar-nav">
          {links.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              onClick={closeMobile}
              className={({ isActive }) =>
                `sidebar-link ${isActive ? "active" : ""}`
              }
            >
              <Icon size={19} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        {user?.role === "admin" && (
          <>
            <div className="sidebar-label">ADMINISTRATION</div>

            <nav className="sidebar-nav">
              <NavLink
                to="/admin"
                onClick={closeMobile}
                className={({ isActive }) =>
                  `sidebar-link ${isActive ? "active" : ""}`
                }
              >
                <ShieldCheck size={19} />
                <span>Admin Dashboard</span>
              </NavLink>
            </nav>
          </>
        )}

        <div className="sidebar-bottom">
          <div className="sidebar-user">
            <div className="user-avatar">
              {fullName.charAt(0).toUpperCase()}
            </div>

            <div className="sidebar-user-info">
              <strong>{fullName}</strong>
              <small>{user?.role || "user"}</small>
            </div>
          </div>

          <button className="sidebar-logout" onClick={onLogout}>
            <LogOut size={18} />
            Sign out
          </button>
        </div>
      </aside>
    </>
  );
}

// ==================================================
// TOPBAR
// ==================================================

function Topbar({ user, onMenu, accountMode, setAccountMode }) {
  const fullName = getUserName(user);

  return (
    <header className="topbar">
      <button className="mobile-menu" onClick={onMenu}>
        <Menu size={22} />
      </button>

      <div className="topbar-left">
        <span className="topbar-greeting">
          Welcome back, {fullName.split(" ")[0]}
        </span>

        <small>Your learning workspace</small>
      </div>

      <div className="topbar-actions">
        <label className="account-selector">
          <span className="account-dot" />

          <select
            value={accountMode}
            onChange={(e) => setAccountMode(e.target.value)}
            aria-label="Choose account view"
          >
            <option value="demo">Demo Account</option>
            <option value="market">Live Market View</option>
          </select>

          <ChevronDown size={15} />
        </label>

        <button className="icon-button" title="Notifications">
          <Bell size={19} />
        </button>

        <div className="topbar-avatar">
          {fullName.charAt(0).toUpperCase()}
        </div>
      </div>
    </header>
  );
}

// ==================================================
// ACCOUNT NOTICE
// ==================================================

function AccountNotice({ accountMode }) {
  return (
    <div className="account-notice">
      <div className="account-notice-icon">
        {accountMode === "demo" ? (
          <Wallet size={18} />
        ) : (
          <Activity size={18} />
        )}
      </div>

      <div>
        <strong>
          {accountMode === "demo" ? "Demo Account" : "Live Market View"}
        </strong>

        <p>
          {accountMode === "demo"
            ? "Practice with virtual funds. No real money is involved."
            : "Market information only. Trading controls are disabled."}
        </p>
      </div>

      <span className="account-status">
        {accountMode === "demo" ? "VIRTUAL FUNDS" : "READ ONLY"}
      </span>
    </div>
  );
}

// ==================================================
// TRANSACTION LIST
// ==================================================

function TransactionList({ transactions = [] }) {
  if (!transactions.length) {
    return <div className="empty-state">No activity to display.</div>;
  }

  return (
    <div className="transaction-list">
      {transactions.map((transaction, index) => {
        const type = String(
          transaction.type || transaction.action || "transaction"
        );

        const isCredit = /deposit|credit|fund|profit|close/i.test(type);

        return (
          <div
            className="transaction-row"
            key={transaction.id || index}
          >
            <div className={`transaction-icon ${isCredit ? "credit" : ""}`}>
              {isCredit ? (
                <ArrowDownLeft size={18} />
              ) : (
                <ArrowUpRight size={18} />
              )}
            </div>

            <div className="transaction-description">
              <strong>{type.replaceAll("_", " ")}</strong>

              <small>
                {transaction.created_at
                  ? new Date(transaction.created_at).toLocaleString()
                  : "Date unavailable"}
              </small>
            </div>

            <strong>{money(transaction.amount)}</strong>
          </div>
        );
      })}
    </div>
  );
}

// ==================================================
// DASHBOARD
// ==================================================

function Dashboard({ user, walletData, transactions, accountMode }) {
  const balance =
    walletData?.balance ??
    walletData?.wallet?.balance ??
    walletData?.availableBalance ??
    0;

  return (
    <>
      <PageTitle
        title="Dashboard"
        description="Your CoinPulse account overview."
      />

      <AccountNotice accountMode={accountMode} />

      <div className="stats-grid">
        <StatCard
          label="Demo Wallet Balance"
          value={money(balance)}
          icon={Wallet}
          detail="Virtual funds only"
        />

        <StatCard
          label="Account Status"
          value={user?.status || "Active"}
          icon={ShieldCheck}
          detail="Your account status"
        />

        <StatCard
          label="Account Type"
          value="Paper Trading"
          icon={Activity}
          detail="Educational simulator"
        />

        <StatCard
          label="Market View"
          value="Read-only feed"
          icon={TrendingUp}
          detail="Twelve Data market feed"
        />
      </div>

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <h3>Account Overview</h3>
              <p>Your account at a glance</p>
            </div>
            <Wallet size={20} />
          </div>

          <div className="balance-display">
            <span>Available virtual balance</span>
            <h2>{money(balance)}</h2>
            <small>Demo funds — not withdrawable</small>
          </div>

          <div className="overview-row">
            <span>Account holder</span>
            <strong>{getUserName(user)}</strong>
          </div>

          <div className="overview-row">
            <span>Email address</span>
            <strong>{user?.email || "Not available"}</strong>
          </div>

          <div className="overview-row">
            <span>Account type</span>
            <strong>Demo</strong>
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <h3>Recent Activity</h3>
              <p>Your latest account transactions</p>
            </div>
            <Clock3 size={20} />
          </div>

          <TransactionList transactions={transactions.slice(0, 5)} />
        </section>
      </div>
    </>
  );
}

// ==================================================
// REAL CANDLESTICK CHART
// ==================================================

function CandlestickMarketChart({
  candles,
  loading,
  error,
  timeframe
}) {
  const chartContainer = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);

  useEffect(() => {
    if (!chartContainer.current) return;

    const chart = createChart(chartContainer.current, {
      width: chartContainer.current.clientWidth,
      height: 360,

      layout: {
        background: { color: "#0c1424" },
        textColor: "#aab8ce",
        fontFamily: "DM Sans, sans-serif"
      },

      grid: {
        vertLines: {
          color: "rgba(150,170,210,0.08)"
        },
        horzLines: {
          color: "rgba(150,170,210,0.08)"
        }
      },

      rightPriceScale: {
        borderColor: "rgba(150,170,210,0.15)"
      },

      timeScale: {
        borderColor: "rgba(150,170,210,0.15)",
        timeVisible: true,
        secondsVisible: false
      },

      crosshair: {
        vertLine: {
          color: "#548cff",
          width: 1,
          style: 2
        },
        horzLine: {
          color: "#548cff",
          width: 1,
          style: 2
        }
      },

      handleScroll: true,
      handleScale: true
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: "#16c784",
      downColor: "#ea3943",
      borderUpColor: "#16c784",
      borderDownColor: "#ea3943",
      wickUpColor: "#16c784",
      wickDownColor: "#ea3943"
    });

    chartRef.current = chart;
    seriesRef.current = candleSeries;

    const resizeObserver = new ResizeObserver(() => {
      if (chartContainer.current) {
        chart.applyOptions({
          width: chartContainer.current.clientWidth
        });
      }
    });

    resizeObserver.observe(chartContainer.current);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!seriesRef.current) return;

    const formattedCandles = candles
      .map((candle) => ({
        time: Number(candle.time),
        open: Number(candle.open),
        high: Number(candle.high),
        low: Number(candle.low),
        close: Number(candle.close)
      }))
      .filter((candle) =>
        Number.isFinite(candle.time) &&
        Number.isFinite(candle.open) &&
        Number.isFinite(candle.high) &&
        Number.isFinite(candle.low) &&
        Number.isFinite(candle.close)
      )
      .sort((a, b) => a.time - b.time);

    if (formattedCandles.length) {
      seriesRef.current.setData(formattedCandles);
      chartRef.current?.timeScale().fitContent();
    }
  }, [candles]);

  return (
    <div className="chart-card">
      <div className="chart-card-heading">
        <div>
          <span className="eyebrow">MARKET CANDLESTICKS</span>
          <h3>{timeframe} Chart</h3>
        </div>

        <span className="chart-preview-tag">TWELVE DATA</span>
      </div>

      {loading && (
        <div className="chart-message">
          Loading market candles...
        </div>
      )}

      {error && (
        <div className="chart-message chart-error">
          {error}
        </div>
      )}

      {!loading && !error && candles.length === 0 && (
        <div className="chart-message">
          No candle data available.
        </div>
      )}

      <div
        ref={chartContainer}
        className="candlestick-chart"
      />

      <div className="chart-footer-info">
        <span>{candles.length} candles loaded</span>
        <span>Educational market-data display</span>
      </div>
    </div>
  );
}

// ==================================================
// TRADING WORKSPACE
// ==================================================

function Trading({ accountMode, onWalletUpdated }) {
  const [selectedMarket, setSelectedMarket] = useState("BTC/USD");
  const [timeframe, setTimeframe] = useState("1M");

  const [marketData, setMarketData] = useState([]);
  const [positions, setPositions] = useState([]);
  const [candles, setCandles] = useState([]);

  const [amount, setAmount] = useState("100");
  const [loading, setLoading] = useState(true);
  const [chartLoading, setChartLoading] = useState(true);
  const [trading, setTrading] = useState(false);

  const [error, setError] = useState("");
  const [chartError, setChartError] = useState("");
  const [message, setMessage] = useState("");

  const selected = marketData.find(
    (item) => item.symbol === selectedMarket
  );

  const currentPrice = Number(selected?.price || 0);

  async function loadMarkets() {
    const result = await apiRequest("/markets");
    const items = result.markets || result.data?.markets || [];
    setMarketData(items);
  }

  async function loadPositions() {
    const result = await apiRequest("/trading/positions");

    const items =
      result.positions ||
      result.data?.positions ||
      result.data ||
      [];

    setPositions(Array.isArray(items) ? items : []);
  }

  async function refreshData() {
    try {
      await Promise.all([
        loadMarkets(),
        loadPositions()
      ]);

      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshData();

    const interval = setInterval(refreshData, 15000);

    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadCandles() {
      try {
        setChartLoading(true);
        setChartError("");

        const interval = timeframeIntervals[timeframe];

        const result = await apiRequest(
          `/markets/candles?symbol=${encodeURIComponent(selectedMarket)}&interval=${interval}&outputsize=100`
        );

        if (cancelled) return;

        const candleData =
          result.candles ||
          result.data?.candles ||
          [];

        setCandles(
          Array.isArray(candleData) ? candleData : []
        );
      } catch (err) {
        if (!cancelled) {
          setChartError(err.message);
          setCandles([]);
        }
      } finally {
        if (!cancelled) {
          setChartLoading(false);
        }
      }
    }

    loadCandles();

    const timer = setInterval(loadCandles, 30000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selectedMarket, timeframe]);

  async function openPosition(side) {
    const tradeAmount = Number(amount);

    if (accountMode !== "demo") {
      setError("Trading is available only in Demo Account mode.");
      return;
    }

    if (!selected || !selected.available || !currentPrice) {
      setError("The selected market price is unavailable.");
      return;
    }

    if (!Number.isFinite(tradeAmount) || tradeAmount <= 0) {
      setError("Enter a valid virtual trade amount.");
      return;
    }

    setTrading(true);
    setError("");
    setMessage("");

    try {
      await apiRequest("/trading/open", {
        method: "POST",
        body: JSON.stringify({
          symbol: selectedMarket,
          side,
          amount: tradeAmount
        })
      });

      setMessage(`${side.toUpperCase()} practice position opened.`);

      await Promise.all([
        loadPositions(),
        onWalletUpdated?.()
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setTrading(false);
    }
  }

  async function closePosition(position) {
    if (accountMode !== "demo") {
      setError("Closing positions is available only in Demo Account mode.");
      return;
    }

    setTrading(true);
    setError("");
    setMessage("");

    try {
      await apiRequest(`/trading/close/${position.id}`, {
        method: "POST"
      });

      setMessage("Practice position closed successfully.");

      await Promise.all([
        loadPositions(),
        onWalletUpdated?.()
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setTrading(false);
    }
  }

  const openPositions = positions.filter(
    (position) => position.status === "open"
  );

  if (loading) return <Loading />;

  return (
    <>
      <PageTitle
        title="Trading Workspace"
        description="Practice with market prices and virtual funds."
      />

      <AccountNotice accountMode={accountMode} />

      {error && <div className="error-message">{error}</div>}
      {message && <div className="success-message">{message}</div>}

      <div className="trading-layout">
        <main className="trading-main">
          <section className="market-heading panel">
            <div>
              <span className="eyebrow">SELECTED MARKET</span>

              <h2>{selectedMarket}</h2>

              <p>
                {selected?.name || "Market"} · {selected?.category || ""}
              </p>

              <h2>
                {currentPrice ? money(currentPrice) : "Price unavailable"}
              </h2>
            </div>

            <select
              className="market-select"
              value={selectedMarket}
              onChange={(e) => setSelectedMarket(e.target.value)}
            >
              {markets.map((market) => (
                <option key={market.symbol} value={market.symbol}>
                  {market.symbol}
                </option>
              ))}
            </select>
          </section>

          <div className="chart-toolbar">
            <span>Chart timeframe</span>

            <div className="timeframe-buttons">
              {["1M", "5M", "15M", "1H", "4H", "1D"].map((item) => (
                <button
                  key={item}
                  className={timeframe === item ? "selected" : ""}
                  onClick={() => setTimeframe(item)}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>

          <CandlestickMarketChart
            candles={candles}
            loading={chartLoading}
            error={chartError}
            timeframe={timeframe}
          />

          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>Open Positions</h3>
                <p>Your active paper trades</p>
              </div>
              <Activity size={20} />
            </div>

            {openPositions.length === 0 ? (
              <div className="empty-state">
                You have no open practice positions.
              </div>
            ) : (
              <div className="position-list">
                {openPositions.map((position) => (
                  <div className="position-row" key={position.id}>
                    <div>
                      <strong>{position.symbol}</strong>
                      <small>
                        {String(position.side).toUpperCase()} · Entry:{" "}
                        {money(position.entry_price)}
                      </small>
                    </div>

                    <div>
                      <strong>
                        {money(position.current_price)}
                      </strong>
                      <small>
                        P/L: {money(position.profit_loss)}
                      </small>
                    </div>

                    <button
                      className="secondary-button"
                      disabled={trading || accountMode !== "demo"}
                      onClick={() => closePosition(position)}
                    >
                      CLOSE POSITION
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="learning-panel panel">
            <div className="panel-heading">
              <div>
                <h3>Trading education</h3>
                <p>Learn the basics of market simulation.</p>
              </div>
              <CircleHelp size={20} />
            </div>

            <div className="learning-grid">
              <div>
                <strong>BUY</strong>
                <p>
                  A practice position that benefits from an increase in price.
                </p>
              </div>

              <div>
                <strong>SELL</strong>
                <p>
                  A practice position that benefits from a decrease in price.
                </p>
              </div>

              <div>
                <strong>Risk management</strong>
                <p>
                  Understand that simulated positions can also produce losses.
                </p>
              </div>
            </div>
          </section>
        </main>

        <aside className="order-panel panel">
          <div className="panel-heading">
            <div>
              <h3>Order Panel</h3>
              <p>Virtual practice orders</p>
            </div>
            <CandlestickChart size={20} />
          </div>

          <div className="order-status">
            <ShieldCheck size={18} />
            <span>Virtual funds only</span>
          </div>

          <label className="order-field">
            Selected market
            <input value={selectedMarket} readOnly />
          </label>

          <label className="order-field">
            Current market price
            <input
              value={currentPrice ? money(currentPrice) : "Unavailable"}
              readOnly
            />
          </label>

          <label className="order-field">
            Virtual practice amount (USD)
            <input
              type="number"
              min="1"
              max="1000000"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Enter amount"
            />
          </label>

          <button
            className="buy-button"
            disabled={
              trading ||
              accountMode !== "demo" ||
              !currentPrice
            }
            onClick={() => openPosition("buy")}
          >
            {trading ? "Processing..." : "BUY"}
          </button>

          <button
            className="sell-button"
            disabled={
              trading ||
              accountMode !== "demo" ||
              !currentPrice
            }
            onClick={() => openPosition("sell")}
          >
            {trading ? "Processing..." : "SELL"}
          </button>

          {accountMode !== "demo" && (
            <p className="order-disclaimer">
              Live Market View is read-only. Switch to Demo Account to practice.
            </p>
          )}

          <small className="order-disclaimer">
            All positions use virtual funds. Market updates depend on
            your data provider.
          </small>
        </aside>
      </div>
    </>
  );
}

// ==================================================
// MARKETS PAGE
// ==================================================

function MarketsPage() {
  const [query, setQuery] = useState("");
  const [marketData, setMarketData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    async function loadMarkets() {
      try {
        const result = await apiRequest("/markets");

        setMarketData(result.markets || result.data?.markets || []);
        setError("");
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    }

    loadMarkets();

    const interval = setInterval(loadMarkets, 15000);

    return () => clearInterval(interval);
  }, []);

  const filteredMarkets = useMemo(
    () =>
      marketData.filter((market) =>
        `${market.name} ${market.symbol}`
          .toLowerCase()
          .includes(query.toLowerCase())
      ),
    [marketData, query]
  );

  return (
    <>
      <PageTitle
        title="Markets"
        description="Explore supported markets and their latest available prices."
      />

      <div className="market-feed-notice">
        <Activity size={18} />

        <div>
          <strong>Market data connected</strong>
          <p>Prices are retrieved from Twelve Data.</p>
        </div>

        <span>MARKET FEED</span>
      </div>

      {error && <div className="error-message">{error}</div>}

      <section className="panel markets-panel">
        <div className="markets-toolbar">
          <div>
            <h3>Market Watchlist</h3>
            <p>Supported CoinPulse markets</p>
          </div>

          <label className="market-search">
            <Search size={17} />

            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search markets..."
            />
          </label>
        </div>

        {loading ? (
          <Loading />
        ) : (
          <div className="market-table">
            <div className="market-table-head">
              <span>ASSET</span>
              <span>SYMBOL</span>
              <span>PRICE (USD)</span>
            </div>

            {filteredMarkets.map((market) => (
              <div className="market-table-row" key={market.symbol}>
                <div className="market-coin">
                  <span className="coin-placeholder">
                    {market.symbol.slice(0, 1)}
                  </span>

                  <div>
                    <strong>{market.name}</strong>
                    <small>{market.category}</small>
                  </div>
                </div>

                <strong>{market.symbol}</strong>

                <strong>
                  {market.available && market.price != null
                    ? money(market.price)
                    : "Unavailable"}
                </strong>
              </div>
            ))}

            {!filteredMarkets.length && (
              <div className="empty-state">
                No matching markets found.
              </div>
            )}
          </div>
        )}
      </section>
    </>
  );
}

// ==================================================
// VIRTUAL WALLET
// ==================================================

function WalletPage({ walletData, accountMode }) {
  const balance =
    walletData?.balance ??
    walletData?.wallet?.balance ??
    walletData?.availableBalance ??
    0;

  return (
    <>
      <PageTitle
        title="Wallet"
        description="Review your CoinPulse virtual account."
      />

      <AccountNotice accountMode={accountMode} />

      <div className="wallet-card">
        <div className="wallet-card-top">
          <span>COINPULSE DEMO WALLET</span>
          <Wallet size={24} />
        </div>

        <p>Available virtual balance</p>
        <h1>{money(balance)}</h1>

        <small>Educational funds only · Not real money</small>
      </div>

      <section className="panel wallet-information">
        <h3>Wallet information</h3>

        <p>
          This wallet is for paper-trading practice. It does not hold real
          money and cannot be used to make real deposits or withdrawals.
        </p>
      </section>
    </>
  );
}

// ==================================================
// TRANSACTIONS PAGE
// ==================================================

function Transactions({ transactions }) {
  return (
    <>
      <PageTitle
        title="Transactions"
        description="Review your account activity."
      />

      <section className="panel">
        <div className="panel-heading">
          <div>
            <h3>Transaction History</h3>
            <p>Your recorded demo-account activity</p>
          </div>
          <CreditCard size={20} />
        </div>

        <TransactionList transactions={transactions} />
      </section>
    </>
  );
}

// ==================================================
// PROFILE
// ==================================================

function Profile({ user, onUserUpdated }) {
  const [fullName, setFullName] = useState(getUserName(user));

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setFullName(getUserName(user));
  }, [user]);

  async function saveProfile(event) {
    event.preventDefault();

    setLoading(true);
    setMessage("");
    setError("");

    try {
      const result = await apiRequest("/users/profile", {
        method: "PATCH",
        body: JSON.stringify({
          full_name: fullName.trim(),
          fullName: fullName.trim(),
          name: fullName.trim()
        })
      });

      const updatedUser =
        result.user || result.data?.user || result.data || result;

      onUserUpdated(updatedUser);
      setMessage("Profile updated successfully.");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <PageTitle
        title="My Profile"
        description="Manage your personal account information."
      />

      <section className="panel profile-panel">
        <div className="profile-heading">
          <div className="profile-avatar">
            {(fullName || "U").charAt(0).toUpperCase()}
          </div>

          <div>
            <h3>{fullName || "CoinPulse User"}</h3>
            <p>{user?.email}</p>
          </div>
        </div>

        <form onSubmit={saveProfile}>
          <label className="form-field">
            Full name
            <input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              maxLength={150}
            />
          </label>

          <label className="form-field">
            Email address
            <input value={user?.email || ""} readOnly />
          </label>

          {message && <div className="success-message">{message}</div>}
          {error && <div className="error-message">{error}</div>}

          <button className="primary-button" disabled={loading}>
            {loading ? "Saving..." : "Save changes"}
          </button>
        </form>
      </section>
    </>
  );
}

// ==================================================
// ADMIN DASHBOARD
// ==================================================

function AdminPage() {
  const [dashboard, setDashboard] = useState(null);
  const [users, setUsers] = useState([]);
  const [activity, setActivity] = useState([]);

  const [tab, setTab] = useState("overview");
  const [error, setError] = useState("");

  async function loadAdmin() {
    try {
      const [
        dashboardResult,
        usersResult,
        activityResult
      ] = await Promise.all([
        apiRequest("/admin/dashboard"),
        apiRequest("/admin/users"),
        apiRequest("/admin/activity")
      ]);

      setDashboard(
        getPayload(dashboardResult, "dashboard")
      );

      setUsers(
        usersResult.users ||
        usersResult.data?.users ||
        usersResult.data ||
        []
      );

      setActivity(
        activityResult.activities ||
        activityResult.activity ||
        activityResult.logs ||
        activityResult.data?.activities ||
        activityResult.data?.activity ||
        activityResult.data ||
        []
      );

      setError("");
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    loadAdmin();
  }, []);

  async function toggleUser(user) {
    try {
      await apiRequest(`/admin/users/${user.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({
          status: user.status === "blocked" ? "active" : "blocked"
        })
      });

      await loadAdmin();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <>
      <PageTitle
        title="Admin Dashboard"
        description="Manage and monitor CoinPulse."
      />

      {error && <div className="error-message">{error}</div>}

      <div className="admin-tabs">
        {["overview", "users", "activity", "access"].map((item) => (
          <button
            key={item}
            className={tab === item ? "active" : ""}
            onClick={() => setTab(item)}
          >
            {item === "access"
              ? "Simulator Access"
              : item.charAt(0).toUpperCase() + item.slice(1)}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <div className="stats-grid">
          <StatCard
            label="Total Users"
            value={dashboard?.totalUsers ?? dashboard?.users ?? users.length}
            icon={Users}
            detail="Registered accounts"
          />

          <StatCard
            label="Active Users"
            value={dashboard?.activeUsers ?? "—"}
            icon={Activity}
            detail="Current active accounts"
          />

          <StatCard
            label="Transactions"
            value={dashboard?.totalTransactions ?? "—"}
            icon={CreditCard}
            detail="Recorded platform activity"
          />

          <StatCard
            label="Platform"
            value="Paper Trading"
            icon={ShieldCheck}
            detail="Virtual funds only"
          />
        </div>
      )}

      {tab === "users" && (
        <section className="panel">
          <h3>Registered Users</h3>

          <div className="admin-table">
            {users.map((user) => (
              <div className="admin-user-row" key={user.id}>
                <div>
                  <strong>{getUserName(user)}</strong>
                  <small>{user.email}</small>
                </div>

                <span>{user.status || "active"}</span>

                <button
                  className="secondary-button"
                  onClick={() => toggleUser(user)}
                  disabled={user.id === undefined}
                >
                  {user.status === "blocked" ? "Unblock" : "Block"}
                </button>
              </div>
            ))}

            {!users.length && (
              <div className="empty-state">No users found.</div>
            )}
          </div>
        </section>
      )}

      {tab === "activity" && (
        <section className="panel">
          <h3>Recent Admin Activity</h3>

          {activity.map((item, index) => (
            <div className="overview-row" key={item.id || index}>
              <span>{item.action || item.activity || "Account activity"}</span>

              <small>
                {item.created_at
                  ? new Date(item.created_at).toLocaleString()
                  : ""}
              </small>
            </div>
          ))}

          {!activity.length && (
            <div className="empty-state">No activity found.</div>
          )}
        </section>
      )}

      {tab === "access" && (
        <AccessAdmin api={apiRequest} />
      )}
    </>
  );
}

// ==================================================
// APP SHELL
// ==================================================

function AppShell({
  user,
  onLogout,
  onUserUpdated,
  walletData,
  transactions,
  onWalletUpdated
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountMode, setAccountMode] = useState("demo");

  return (
    <div className="app-layout">
      <Sidebar
        user={user}
        onLogout={onLogout}
        mobileOpen={mobileOpen}
        closeMobile={() => setMobileOpen(false)}
      />

      <div className="main-area">
        <Topbar
          user={user}
          onMenu={() => setMobileOpen(true)}
          accountMode={accountMode}
          setAccountMode={setAccountMode}
        />

        <main className="page-content">
          <Routes>
            <Route
              path="/dashboard"
              element={
                <Dashboard
                  user={user}
                  walletData={walletData}
                  transactions={transactions}
                  accountMode={accountMode}
                />
              }
            />

            <Route
              path="/trading"
              element={
                <Trading
                  accountMode={accountMode}
                  onWalletUpdated={onWalletUpdated}
                />
              }
            />

            <Route
              path="/markets"
              element={<MarketsPage />}
            />

            <Route
              path="/wallet"
              element={
                <WalletPage
                  walletData={walletData}
                  accountMode={accountMode}
                />
              }
            />

            <Route
              path="/transactions"
              element={<Transactions transactions={transactions} />}
            />

            <Route
              path="/profile"
              element={
                <Profile
                  user={user}
                  onUserUpdated={onUserUpdated}
                />
              }
            />

            <Route
              path="/admin"
              element={
                user?.role === "admin"
                  ? <AdminPage />
                  : <Navigate to="/dashboard" replace />
              }
            />

            <Route
              path="*"
              element={<Navigate to="/dashboard" replace />}
            />
          </Routes>

          <footer className="app-footer">
            <span>© {new Date().getFullYear()} CoinPulse</span>
            <span>Educational paper-trading platform</span>
          </footer>
        </main>
      </div>
    </div>
  );
}

// ==================================================
// ROOT
// ==================================================

function Root() {
  const [user, setUser] = useState(null);
  const [walletData, setWalletData] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);

  async function loadAccount() {
    const result = await apiRequest("/auth/me");

    const currentUser =
      result.user ||
      result.data?.user ||
      result.data ||
      result;

    setUser(currentUser);

    await refreshWalletData();
  }

  async function refreshWalletData() {
    const [
      walletResult,
      transactionResult
    ] = await Promise.all([
      apiRequest("/wallet"),
      apiRequest("/transactions")
    ]);

    setWalletData(getPayload(walletResult, "wallet"));

    const items =
      transactionResult.transactions ||
      transactionResult.data?.transactions ||
      transactionResult.data ||
      [];

    setTransactions(Array.isArray(items) ? items : []);
  }

  useEffect(() => {
    async function initialize() {
      if (!sessionStorage.getItem(TOKEN_KEY)) {
        setLoading(false);
        return;
      }

      try {
        await loadAccount();
      } catch {
        sessionStorage.removeItem(TOKEN_KEY);
        setUser(null);
      } finally {
        setLoading(false);
      }
    }

    initialize();
  }, []);

  async function handleAuthenticated() {
    await loadAccount();
  }

  async function handleLogout() {
    try {
      await apiRequest("/auth/logout", { method: "POST" });
    } catch {
      // Clear local session even if logout endpoint is unavailable.
    }

    sessionStorage.removeItem(TOKEN_KEY);
    setUser(null);
    setWalletData(null);
    setTransactions([]);
  }

  function handleUserUpdated(updatedUser) {
    setUser((previous) => ({
      ...previous,
      ...updatedUser
    }));
  }

  if (loading) return <Loading />;

  return (
    <Routes>
      <Route
        path="/login"
        element={
          user
            ? <Navigate to="/dashboard" replace />
            : <AuthPage onAuthenticated={handleAuthenticated} />
        }
      />

      <Route
        path="/register"
        element={
          user
            ? <Navigate to="/dashboard" replace />
            : <AuthPage onAuthenticated={handleAuthenticated} />
        }
      />

      <Route
        path="/access-pending"
        element={
          user
            ? (
              user.role === "admin"
                ? <Navigate to="/dashboard" replace />
                : <AccessPending api={apiRequest} />
            )
            : <Navigate to="/login" replace />
        }
      />

      <Route
        path="/*"
        element={
          user ? (
            <AccessGate api={apiRequest} user={user}>
              <AppShell
                user={user}
                onLogout={handleLogout}
                onUserUpdated={handleUserUpdated}
                walletData={walletData}
                transactions={transactions}
                onWalletUpdated={refreshWalletData}
              />
            </AccessGate>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
    </Routes>
  );
}

// ==================================================
// COINPULSE APP
// ==================================================

export function CoinPulseApp() {
  return (
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  );
}

export default CoinPulseApp;
