
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");

const app = express();

const PORT = Number(process.env.PORT) || 5000;
const JWT_SECRET = process.env.JWT_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
const TWELVE_DATA_API_KEY = process.env.TWELVE_DATA_API_KEY;

if (!JWT_SECRET || !DATABASE_URL) {
  throw new Error("JWT_SECRET and DATABASE_URL are required.");
}

if (typeof fetch !== "function") {
  throw new Error("Node.js 18 or newer is required.");
}

// ==================================================
// DATABASE
// ==================================================

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl:
    process.env.DATABASE_SSL === "true"
      ? { rejectUnauthorized: false }
      : undefined,
  max: Number(process.env.DB_POOL_MAX) || 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

const allowedOrigins = (
  process.env.FRONTEND_URL || "http://localhost:5173"
)
  .split(",")
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (
        !origin ||
        allowedOrigins.includes(origin.replace(/\/$/, ""))
      ) {
        return callback(null, true);
      }

      return callback(
        new Error("This frontend origin is not allowed by CORS.")
      );
    },
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json({ limit: "6mb" }));

// ==================================================
// CONFIGURATION
// ==================================================

const MARKETS = [
  { symbol: "BTC/USD", name: "Bitcoin", category: "Crypto" },
  { symbol: "ETH/USD", name: "Ethereum", category: "Crypto" },
  { symbol: "EUR/USD", name: "EUR/USD", category: "Forex" },
  { symbol: "GBP/USD", name: "GBP/USD", category: "Forex" },
  { symbol: "USD/JPY", name: "USD/JPY", category: "Forex" },
  { symbol: "XAU/USD", name: "Gold", category: "Commodity" },
];

// Cache durations
const PRICE_CACHE_DURATION = 5 * 60 * 1000;
const CANDLE_CACHE_DURATION = 5 * 60 * 1000;

// Rate-limit cooldown
const NORMAL_COOLDOWN = 60 * 1000;

let providerCooldownUntil = 0;

const priceCache = new Map();
const candleCache = new Map();

const priceRequests = new Map();
const candleRequests = new Map();

const ALLOWED_INTERVALS = [
  "1min",
  "5min",
  "15min",
  "30min",
  "45min",
  "1h",
  "2h",
  "4h",
  "8h",
  "1day",
  "1week",
  "1month",
];

// ==================================================
// GENERAL HELPERS
// ==================================================

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const createToken = (user) =>
  jwt.sign({ id: user.id }, JWT_SECRET, {
    expiresIn: "7d",
  });

async function logActivity(userId, action, details = "") {
  await pool.query(
    `INSERT INTO activity_logs (user_id, action, details)
     VALUES ($1, $2, $3)`,
    [userId, action, details]
  );
}

function safeUser(user) {
  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    role: user.role,
    status: user.status,
    created_at: user.created_at,
  };
}

function validAmount(value) {
  const amount = Number(value);

  return (
    Number.isFinite(amount) &&
    amount > 0 &&
    amount <= 1000000
  );
}

function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function getMarket(symbol) {
  return MARKETS.find(
    (market) =>
      market.symbol === String(symbol || "").toUpperCase()
  );
}

function getNextUtcMidnight() {
  const now = new Date();

  return Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1
  );
}

function getCooldownSeconds() {
  return Math.max(
    1,
    Math.ceil((providerCooldownUntil - Date.now()) / 1000)
  );
}

function isProviderCoolingDown() {
  return Date.now() < providerCooldownUntil;
}

function isRateLimitMessage(message) {
  return /limit|credits|api calls|frequency|too many requests|429/i.test(
    String(message || "")
  );
}

function activateProviderCooldown(message = "") {
  const dailyLimit = /daily|800.*credit|daily.*limit/i.test(message);

  providerCooldownUntil = dailyLimit
    ? getNextUtcMidnight()
    : Date.now() + NORMAL_COOLDOWN;

  console.warn(
    "TWELVE DATA COOLDOWN:",
    getCooldownSeconds(),
    "seconds"
  );
}

// ==================================================
// DATABASE INITIALIZATION
// ==================================================

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      full_name VARCHAR(150) NOT NULL,
      email VARCHAR(255) NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(30) DEFAULT 'user',
      status VARCHAR(30) DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique_idx
    ON users (LOWER(email));

    CREATE TABLE IF NOT EXISTS wallets (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE
        REFERENCES users(id) ON DELETE CASCADE,
      balance NUMERIC(18,2) DEFAULT 10000,
      currency VARCHAR(10) DEFAULT 'USD',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
      type VARCHAR(30) NOT NULL,
      amount NUMERIC(18,2) NOT NULL,
      description TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER
        REFERENCES users(id) ON DELETE SET NULL,
      action VARCHAR(100) NOT NULL,
      details TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS subscription_payments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      plan VARCHAR(20) NOT NULL CHECK (plan IN ('monthly', 'yearly')),
      amount_ngn INTEGER NOT NULL CHECK (amount_ngn IN (1000, 10000)),
      file_name TEXT NOT NULL,
      mime_type VARCHAR(100) NOT NULL,
      file_base64 TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected')),
      review_note TEXT,
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      reviewed_at TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      plan VARCHAR(20) NOT NULL CHECK (plan IN ('monthly', 'yearly')),
      starts_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS subscription_payments_status_idx
      ON subscription_payments(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS trading_positions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
      symbol VARCHAR(30) NOT NULL,
      side VARCHAR(10) NOT NULL
        CHECK (side IN ('buy', 'sell')),
      stake NUMERIC(18,2) NOT NULL,
      entry_price NUMERIC(24,10) NOT NULL,
      exit_price NUMERIC(24,10),
      profit_loss NUMERIC(18,2) DEFAULT 0,
      status VARCHAR(20) DEFAULT 'open'
        CHECK (status IN ('open', 'closed')),
      opened_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      closed_at TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS trading_positions_user_idx
    ON trading_positions(user_id, status);

    CREATE INDEX IF NOT EXISTS trading_positions_date_idx
    ON trading_positions(opened_at DESC);
  `);

  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name VARCHAR(150);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(255);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(30) DEFAULT 'user';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'active';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

    ALTER TABLE wallets ADD COLUMN IF NOT EXISTS user_id INTEGER;
    ALTER TABLE wallets ADD COLUMN IF NOT EXISTS balance NUMERIC(18,2) DEFAULT 10000;
    ALTER TABLE wallets ADD COLUMN IF NOT EXISTS currency VARCHAR(10) DEFAULT 'USD';
    ALTER TABLE wallets ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS user_id INTEGER;
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS type VARCHAR(30);
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS amount NUMERIC(18,2);
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS description TEXT;
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

    ALTER TABLE activity_logs ADD COLUMN IF NOT EXISTS user_id INTEGER;
    ALTER TABLE activity_logs ADD COLUMN IF NOT EXISTS action VARCHAR(100);
    ALTER TABLE activity_logs ADD COLUMN IF NOT EXISTS details TEXT;
    ALTER TABLE activity_logs ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
  `);

  await pool.query(`
    UPDATE users
    SET role = 'user'
    WHERE role IS NULL OR TRIM(role) = '';

    UPDATE users
    SET status = 'active'
    WHERE status IS NULL OR TRIM(status) = '';
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx
    ON users (LOWER(email))
    WHERE email IS NOT NULL;
  `);

  await pool.query(`
    INSERT INTO wallets (user_id, balance, currency)
    SELECT u.id, 10000, 'USD'
    FROM users u
    WHERE NOT EXISTS (
      SELECT 1 FROM wallets w WHERE w.user_id = u.id
    );
  `);

  console.log("DATABASE TABLES READY");
  console.log("TRADING TABLES READY");
}

// Initialize the database once per running application instance.
// This also works with Vercel's request-based execution.
let databaseReady;

function ensureDatabase() {
  if (!databaseReady) {
    databaseReady = initializeDatabase().catch((error) => {
      databaseReady = null;
      throw error;
    });
  }

  return databaseReady;
}

app.use((req, res, next) => {
  ensureDatabase()
    .then(() => next())
    .catch(next);
});

// ==================================================
// TWELVE DATA REQUEST HELPER
// ==================================================

async function twelveDataRequest(endpoint, params = {}) {
  if (!TWELVE_DATA_API_KEY) {
    throw new Error("Twelve Data API key is not configured.");
  }

  if (isProviderCoolingDown()) {
    const error = new Error(
      `Twelve Data is temporarily rate-limited. Retry in ${getCooldownSeconds()} seconds.`
    );

    error.rateLimited = true;
    throw error;
  }

  const url = new URL(
    `https://api.twelvedata.com/${endpoint}`
  );

  Object.entries(params).forEach(([key, value]) => {
    url.searchParams.set(key, String(value));
  });

  url.searchParams.set("apikey", TWELVE_DATA_API_KEY);

  let response;

  try {
    response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    if (
      error.name === "TimeoutError" ||
      error.name === "AbortError"
    ) {
      throw new Error("Twelve Data request timed out.");
    }

    console.error("TWELVE DATA CONNECTION ERROR:", error.message);
    throw new Error("Could not connect to Twelve Data.");
  }

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error("Twelve Data returned an invalid response.");
  }

  const providerCode = Number(data.code);

  const providerMessage =
    data.message || data.error || "";

  const providerError =
    !response.ok ||
    data.status === "error" ||
    (Number.isFinite(providerCode) && providerCode >= 400);

  if (providerError) {
    console.error("TWELVE DATA ERROR:", {
      endpoint,
      httpStatus: response.status,
      code: data.code || null,
      message: providerMessage,
    });

    if (
      response.status === 429 ||
      providerCode === 429 ||
      isRateLimitMessage(providerMessage)
    ) {
      activateProviderCooldown(providerMessage);

      const error = new Error(
        `Twelve Data rate limit reached. Retry in ${getCooldownSeconds()} seconds.`
      );

      error.rateLimited = true;
      throw error;
    }

    if (
      response.status === 401 ||
      /apikey|api key|unauthorized|invalid key/i.test(providerMessage)
    ) {
      throw new Error("Twelve Data rejected the API key.");
    }

    throw new Error(
      `Twelve Data: ${providerMessage || "Provider request failed."}`
    );
  }

  return data;
}

// ==================================================
// LIVE MARKET PRICES
// ==================================================

async function getMarketPrice(symbol) {
  const market = getMarket(symbol);

  if (!market) {
    throw new Error("Unsupported market symbol.");
  }

  const cached = priceCache.get(market.symbol);

  if (
    cached &&
    Date.now() - cached.timestamp < PRICE_CACHE_DURATION
  ) {
    return cached.price;
  }

  // Reuse an already-running request for this symbol.
  if (priceRequests.has(market.symbol)) {
    return priceRequests.get(market.symbol);
  }

  const request = (async () => {
    try {
      const data = await twelveDataRequest("price", {
        symbol: market.symbol,
      });

      const price = Number(data.price);

      if (!Number.isFinite(price) || price <= 0) {
        throw new Error("Twelve Data returned an invalid price.");
      }

      priceCache.set(market.symbol, {
        price,
        timestamp: Date.now(),
      });

      return price;
    } catch (error) {
      // Use an older cached value if the provider is unavailable.
      if (cached && (error.rateLimited || isProviderCoolingDown())) {
        console.warn(
          `Using cached price for ${market.symbol}.`
        );

        return cached.price;
      }

      throw error;
    } finally {
      priceRequests.delete(market.symbol);
    }
  })();

  priceRequests.set(market.symbol, request);

  return request;
}

function isPriceStale(symbol) {
  const cached = priceCache.get(symbol);

  return Boolean(
    cached &&
    Date.now() - cached.timestamp >= PRICE_CACHE_DURATION
  );
}

// ==================================================
// CANDLE TIME CONVERSION
// ==================================================

function parseCandleTime(value) {
  const datetime = String(value || "").trim();

  if (!datetime) return null;

  const match = datetime.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/
  );

  if (match) {
    const [
      ,
      year,
      month,
      day,
      hour,
      minute,
      second,
    ] = match;

    const timestamp = Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second)
    );

    return Math.floor(timestamp / 1000);
  }

  const parsed = Date.parse(datetime);

  return Number.isFinite(parsed)
    ? Math.floor(parsed / 1000)
    : null;
}

// ==================================================
// HISTORICAL CANDLESTICKS
// ==================================================

async function getMarketCandles(
  symbol,
  interval = "1min",
  outputsize = 100
) {
  const market = getMarket(symbol);

  if (!market) {
    throw new Error("Unsupported market symbol.");
  }

  if (!ALLOWED_INTERVALS.includes(interval)) {
    throw new Error("Unsupported candle interval.");
  }

  const safeOutputsize = Math.min(
    Math.max(Number(outputsize) || 100, 10),
    500
  );

  const cacheKey =
    `${market.symbol}:${interval}:${safeOutputsize}`;

  const cached = candleCache.get(cacheKey);

  if (
    cached &&
    Date.now() - cached.timestamp < CANDLE_CACHE_DURATION
  ) {
    return cached.candles;
  }

  if (candleRequests.has(cacheKey)) {
    return candleRequests.get(cacheKey);
  }

  const request = (async () => {
    try {
      const data = await twelveDataRequest("time_series", {
        symbol: market.symbol,
        interval,
        outputsize: safeOutputsize,
        timezone: "UTC",
        order: "ASC",
      });

      if (!Array.isArray(data.values)) {
        throw new Error(
          "Twelve Data did not return historical candle data."
        );
      }

      const candles = data.values
        .map((item) => {
          const time = parseCandleTime(item.datetime);

          const open = Number(item.open);
          const high = Number(item.high);
          const low = Number(item.low);
          const close = Number(item.close);

          if (
            time === null ||
            !Number.isFinite(open) ||
            !Number.isFinite(high) ||
            !Number.isFinite(low) ||
            !Number.isFinite(close) ||
            open <= 0 ||
            high <= 0 ||
            low <= 0 ||
            close <= 0 ||
            high < Math.max(open, close, low) ||
            low > Math.min(open, close, high)
          ) {
            return null;
          }

          return { time, open, high, low, close };
        })
        .filter(Boolean)
        .sort((a, b) => a.time - b.time);

      if (!candles.length) {
        throw new Error("No valid historical candles were returned.");
      }

      const uniqueCandles = candles.filter(
        (candle, index, array) =>
          index === 0 ||
          candle.time !== array[index - 1].time
      );

      candleCache.set(cacheKey, {
        candles: uniqueCandles,
        timestamp: Date.now(),
      });

      return uniqueCandles;
    } catch (error) {
      if (cached && (error.rateLimited || isProviderCoolingDown())) {
        console.warn(
          `Using cached candles for ${market.symbol}.`
        );

        return cached.candles;
      }

      throw error;
    } finally {
      candleRequests.delete(cacheKey);
    }
  })();

  candleRequests.set(cacheKey, request);

  return request;
}

function areCandlesStale(symbol, interval, outputsize) {
  const key = `${symbol}:${interval}:${outputsize}`;
  const cached = candleCache.get(key);

  return Boolean(
    cached &&
    Date.now() - cached.timestamp >= CANDLE_CACHE_DURATION
  );
}

// ==================================================
// PAPER TRADING CALCULATIONS
// ==================================================

function calculateProfitLoss(
  side,
  entryPrice,
  currentPrice,
  stake
) {
  const movement =
    side === "buy"
      ? (currentPrice - entryPrice) / entryPrice
      : (entryPrice - currentPrice) / entryPrice;

  return roundMoney(
    Math.max(-stake, movement * stake)
  );
}

// ==================================================
// AUTHENTICATION
// ==================================================

const requireAuth = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization;

  if (!header || !header.startsWith("Bearer ")) {
    return res.status(401).json({
      message: "Authentication required.",
    });
  }

  const token = header.slice(7).trim();

  if (!token) {
    return res.status(401).json({
      message: "Authentication required.",
    });
  }

  let decoded;

  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({
      message: "Invalid or expired session. Please log in again.",
    });
  }

  const result = await pool.query(
    `SELECT id, full_name, email, role, status, created_at
     FROM users
     WHERE id = $1`,
    [decoded.id]
  );

  if (!result.rows.length) {
    return res.status(401).json({
      message: "User account not found.",
    });
  }

  const user = result.rows[0];

  if (user.status !== "active") {
    return res.status(403).json({
      message: "Your account is not active.",
    });
  }

  req.user = user;
  next();
});

const requireAdmin = (req, res, next) => {
  if (req.user.role !== "admin") {
    return res.status(403).json({
      message: "Administrator access required.",
    });
  }

  next();
};

// ==================================================
// HEALTH CHECK
// ==================================================

app.get("/", (req, res) => {
  res.json({
    message: "CoinPulse API is running.",
    mode: "Demo trading with subscription access workflow",
    realMoneyTrading: false,
    subscriptionSystem: true,
    receiptVerification: "manual-bank-record-review",
  });
});

app.get(
  "/api/health",
  asyncHandler(async (req, res) => {
    await pool.query("SELECT 1");

    res.json({
      status: "healthy",
      database: "connected",
      marketDataConfigured: Boolean(TWELVE_DATA_API_KEY),
      providerCoolingDown: isProviderCoolingDown(),
      providerRetryAfter: isProviderCoolingDown()
        ? getCooldownSeconds()
        : 0,
      mode: "paper-trading",
      realMoneyTrading: false,
      subscriptionSystem: true,
    });
  })
);

// ==================================================
// REGISTER
// ==================================================

app.post(
  "/api/auth/register",
  asyncHandler(async (req, res) => {
    const fullName =
      req.body.full_name ||
      req.body.fullName ||
      req.body.name;

    const { email, password } = req.body;

    if (!fullName || !email || !password) {
      return res.status(400).json({
        message: "All fields are required.",
      });
    }

    if (String(fullName).trim().length > 150) {
      return res.status(400).json({
        message: "Full name is too long.",
      });
    }

    if (String(password).length < 8) {
      return res.status(400).json({
        message: "Password must be at least 8 characters.",
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    const existing = await pool.query(
      "SELECT id FROM users WHERE LOWER(email) = $1",
      [normalizedEmail]
    );

    if (existing.rows.length) {
      return res.status(409).json({
        message: "Email already registered.",
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const result = await client.query(
        `INSERT INTO users
         (full_name, email, password_hash, role, status)
         VALUES ($1, $2, $3, 'user', 'active')
         RETURNING id, full_name, email, role, status, created_at`,
        [
          String(fullName).trim(),
          normalizedEmail,
          passwordHash,
        ]
      );

      const user = result.rows[0];

      await client.query(
        `INSERT INTO wallets (user_id, balance, currency)
         VALUES ($1, 10000, 'USD')`,
        [user.id]
      );

      await client.query(
        `INSERT INTO activity_logs (user_id, action, details)
         VALUES ($1, $2, $3)`,
        [
          user.id,
          "REGISTER",
          "New educational paper-trading account created.",
        ]
      );

      await client.query("COMMIT");

      res.status(201).json({
        message: "Account created successfully.",
        token: createToken(user),
        user: safeUser(user),
        mode: "paper-trading",
        realMoneyTrading: false,
      });
    } catch (error) {
      await client.query("ROLLBACK");

      if (error.code === "23505") {
        return res.status(409).json({
          message: "Email already registered.",
        });
      }

      throw error;
    } finally {
      client.release();
    }
  })
);

// ==================================================
// LOGIN
// ==================================================

app.post(
  "/api/auth/login",
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        message: "Email and password are required.",
      });
    }

    const result = await pool.query(
      "SELECT * FROM users WHERE LOWER(email) = $1",
      [String(email).trim().toLowerCase()]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        message: "Incorrect email or password.",
      });
    }

    const user = result.rows[0];

    const validPassword = await bcrypt.compare(
      password,
      user.password_hash
    );

    if (!validPassword) {
      return res.status(401).json({
        message: "Incorrect email or password.",
      });
    }

    if (user.status !== "active") {
      return res.status(403).json({
        message: "Your account is not active.",
      });
    }

    await logActivity(user.id, "LOGIN", "User logged in.");

    res.json({
      message: "Login successful.",
      token: createToken(user),
      user: safeUser(user),
      mode: "paper-trading",
      realMoneyTrading: false,
    });
  })
);

// ==================================================
// CURRENT USER
// ==================================================

app.get(
  "/api/auth/me",
  requireAuth,
  (req, res) => {
    res.json({
      user: safeUser(req.user),
    });
  }
);

// ==================================================
// LOGOUT
// ==================================================

app.post(
  "/api/auth/logout",
  requireAuth,
  asyncHandler(async (req, res) => {
    await logActivity(
      req.user.id,
      "LOGOUT",
      "User logged out."
    );

    res.json({
      message: "Logged out successfully.",
    });
  })
);

// ==================================================
// USER PROFILE
// ==================================================

app.patch(
  "/api/users/profile",
  requireAuth,
  asyncHandler(async (req, res) => {
    const fullName =
      req.body.full_name ||
      req.body.fullName ||
      req.body.name;

    if (!fullName || !String(fullName).trim()) {
      return res.status(400).json({
        message: "Full name is required.",
      });
    }

    if (String(fullName).trim().length > 150) {
      return res.status(400).json({
        message: "Full name is too long.",
      });
    }

    const result = await pool.query(
      `UPDATE users
       SET full_name = $1
       WHERE id = $2
       RETURNING id, full_name, email, role, status, created_at`,
      [String(fullName).trim(), req.user.id]
    );

    await logActivity(
      req.user.id,
      "PROFILE_UPDATED",
      "Profile name updated."
    );

    res.json({
      message: "Profile updated.",
      user: safeUser(result.rows[0]),
    });
  })
);

// ==================================================
// SUBSCRIPTIONS AND RECEIPT REVIEW
// ==================================================

const SUBSCRIPTION_PLANS = {
  monthly: { amount: 1000, term: "month" },
  yearly: { amount: 10000, term: "year" },
};

async function getSubscriptionForUser(userId) {
  const result = await pool.query(
    `SELECT plan, starts_at, expires_at,
            (status = 'active' AND expires_at > NOW()) AS active
     FROM user_subscriptions WHERE user_id = $1`,
    [userId]
  );
  return result.rows[0] || null;
}

app.get("/api/subscription/status", requireAuth, asyncHandler(async (req, res) => {
  const [subscription, latest] = await Promise.all([
    getSubscriptionForUser(req.user.id),
    pool.query(
      `SELECT id, plan, status, review_note, created_at
       FROM subscription_payments WHERE user_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [req.user.id]
    )
  ]);
  res.json({
    subscription: subscription ? {
      ...subscription,
      active: Boolean(subscription.active),
      expiresAt: subscription.expires_at
    } : { active: false },
    latestPayment: latest.rows[0] || null,
    plans: SUBSCRIPTION_PLANS,
    paymentInstructions: {
      bank: "Moniepoint",
      accountNumber: "9158683403",
      accountName: "SOLOMON OYEDOKUN"
    },
    receiptVerification: "manual-bank-record-review"
  });
}));

app.post("/api/subscription/receipt", requireAuth, asyncHandler(async (req, res) => {
  const { plan, fileName, mimeType, fileBase64 } = req.body || {};
  const selectedPlan = SUBSCRIPTION_PLANS[plan];
  const allowedTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

  if (!selectedPlan) return res.status(400).json({ message: "Choose a valid subscription plan." });
  if (!fileName || typeof fileName !== "string" || fileName.length > 180) {
    return res.status(400).json({ message: "A valid receipt filename is required." });
  }
  if (!allowedTypes.includes(mimeType) || typeof fileBase64 !== "string") {
    return res.status(400).json({ message: "Upload a JPG, PNG, WEBP, or PDF receipt." });
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64) || fileBase64.length > 5_600_000) {
    return res.status(400).json({ message: "Receipt file is invalid or exceeds 4 MB." });
  }

  const existing = await pool.query(
    `SELECT id FROM subscription_payments
     WHERE user_id = $1 AND status = 'pending' LIMIT 1`,
    [req.user.id]
  );
  if (existing.rows.length) {
    return res.status(409).json({ message: "You already have a receipt awaiting review." });
  }

  const result = await pool.query(
    `INSERT INTO subscription_payments
     (user_id, plan, amount_ngn, file_name, mime_type, file_base64)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, plan, status, created_at`,
    [req.user.id, plan, selectedPlan.amount, fileName, mimeType, fileBase64]
  );
  await logActivity(req.user.id, "SUBSCRIPTION_RECEIPT_SUBMITTED", `Receipt submitted for ${plan} plan; awaiting bank-record verification.`);
  res.status(201).json({
    message: "Receipt submitted. Your live subscription remains locked until the transfer is verified.",
    payment: result.rows[0]
  });
}));

app.get("/api/admin/subscription-payments", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const result = await pool.query(
    `SELECT p.id, p.plan, p.amount_ngn, p.file_name, p.mime_type,
            p.file_base64, p.status, p.review_note, p.created_at,
            u.full_name, u.email
     FROM subscription_payments p
     JOIN users u ON u.id = p.user_id
     ORDER BY p.created_at DESC LIMIT 100`
  );
  res.json({ payments: result.rows });
}));

app.patch("/api/admin/subscription-payments/:id", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const paymentId = Number(req.params.id);
  const { decision, note } = req.body || {};
  if (!Number.isInteger(paymentId) || paymentId <= 0 || !["approve", "reject"].includes(decision)) {
    return res.status(400).json({ message: "Invalid payment review request." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT * FROM subscription_payments WHERE id = $1 FOR UPDATE`,
      [paymentId]
    );
    if (!found.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "Payment request not found." });
    }
    const payment = found.rows[0];
    if (payment.status !== "pending") {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "This payment has already been reviewed." });
    }

    if (decision === "approve") {
      const plan = SUBSCRIPTION_PLANS[payment.plan];
      if (!plan || Number(payment.amount_ngn) !== plan.amount) {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: "Payment amount does not match the selected plan." });
      }
      await client.query(
        `INSERT INTO user_subscriptions (user_id, plan, starts_at, expires_at, status)
         VALUES (
           $1, $2, NOW(),
           NOW() + CASE WHEN $3 = 'monthly' THEN INTERVAL '1 month' ELSE INTERVAL '1 year' END,
           'active'
         )
         ON CONFLICT (user_id) DO UPDATE
         SET plan = EXCLUDED.plan,
             starts_at = CASE
               WHEN user_subscriptions.expires_at > NOW()
                 THEN user_subscriptions.starts_at
               ELSE NOW()
             END,
             expires_at = GREATEST(user_subscriptions.expires_at, NOW())
               + CASE WHEN $3 = 'monthly' THEN INTERVAL '1 month' ELSE INTERVAL '1 year' END,
             status = 'active',
             updated_at = NOW()`,
        [payment.user_id, payment.plan, payment.plan]
      );
    }

    await client.query(
      `UPDATE subscription_payments
       SET status = $1, review_note = $2, reviewed_by = $3, reviewed_at = NOW()
       WHERE id = $4`,
      [decision === "approve" ? "approved" : "rejected", String(note || "").slice(0, 500), req.user.id, paymentId]
    );
    await client.query(
      `INSERT INTO activity_logs (user_id, action, details)
       VALUES ($1, $2, $3)`,
      [payment.user_id, decision === "approve" ? "SUBSCRIPTION_ACTIVATED" : "SUBSCRIPTION_REJECTED", `Subscription payment #${paymentId} ${decision}d by administrator.`]
    );
    await client.query("COMMIT");
    res.json({ message: decision === "approve" ? "Subscription activated for the selected term." : "Payment receipt rejected." });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

// ==================================================
// VIRTUAL WALLET
// ==================================================

app.get(
  "/api/wallet",
  requireAuth,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT id, balance, currency
       FROM wallets
       WHERE user_id = $1`,
      [req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        message: "Wallet not found.",
      });
    }

    res.json({
      wallet: result.rows[0],
      mode: "virtual-funds",
      realMoneyTrading: false,
    });
  })
);

// ==================================================
// MARKET LIST
// ==================================================

app.get(
  "/api/markets",
  requireAuth,
  asyncHandler(async (req, res) => {
    const results = await Promise.all(
      MARKETS.map(async (market) => {
        try {
          const price = await getMarketPrice(market.symbol);

          return {
            ...market,
            price,
            available: true,
            stale: isPriceStale(market.symbol),
            message: null,
          };
        } catch (error) {
          console.error(
            `MARKET PRICE ERROR (${market.symbol}):`,
            error.message
          );

          return {
            ...market,
            price: null,
            available: false,
            stale: false,
            message: error.message,
          };
        }
      })
    );

    const availableMarkets = results.filter(
      (market) => market.available
    ).length;

    res.json({
      markets: results,
      provider: "Twelve Data",
      availableMarkets,
      totalMarkets: results.length,
      providerConfigured: Boolean(TWELVE_DATA_API_KEY),
      providerCoolingDown: isProviderCoolingDown(),
      providerRetryAfter: isProviderCoolingDown()
        ? getCooldownSeconds()
        : 0,
      mode: "live-market-data-paper-trading",
      timestamp: new Date().toISOString(),
    });
  })
);

// ==================================================
// SINGLE MARKET PRICE
// ==================================================

app.get(
  "/api/markets/price",
  requireAuth,
  asyncHandler(async (req, res) => {
    const market = getMarket(req.query.symbol);

    if (!market) {
      return res.status(400).json({
        message: "Unsupported market symbol.",
        supportedMarkets: MARKETS.map((item) => item.symbol),
      });
    }

    const price = await getMarketPrice(market.symbol);

    res.json({
      symbol: market.symbol,
      name: market.name,
      price,
      stale: isPriceStale(market.symbol),
      timestamp: new Date().toISOString(),
      provider: "Twelve Data",
      mode: "live-market-data-paper-trading",
    });
  })
);

// ==================================================
// CANDLESTICK API
// ==================================================

app.get(
  "/api/markets/candles",
  requireAuth,
  asyncHandler(async (req, res) => {
    const symbol = String(
      req.query.symbol || ""
    ).toUpperCase();

    const interval = String(
      req.query.interval || "1min"
    );

    const outputsize = Math.min(
      Math.max(Number(req.query.outputsize) || 100, 10),
      500
    );

    if (!getMarket(symbol)) {
      return res.status(400).json({
        message: "Unsupported market symbol.",
        supportedMarkets: MARKETS.map(
          (market) => market.symbol
        ),
      });
    }

    if (!ALLOWED_INTERVALS.includes(interval)) {
      return res.status(400).json({
        message: "Unsupported interval.",
        supportedIntervals: ALLOWED_INTERVALS,
      });
    }

    const candles = await getMarketCandles(
      symbol,
      interval,
      outputsize
    );

    res.json({
      symbol,
      interval,
      provider: "Twelve Data",
      candles,
      count: candles.length,
      stale: areCandlesStale(symbol, interval, outputsize),
      providerCoolingDown: isProviderCoolingDown(),
      timestamp: new Date().toISOString(),
      mode: "live-market-data-paper-trading",
    });
  })
);

// ==================================================
// OPEN SIMULATED POSITION
// ==================================================

app.post(
  "/api/trading/open",
  requireAuth,
  asyncHandler(async (req, res) => {
    const symbol = String(
      req.body.symbol || ""
    ).toUpperCase();

    const side = String(
      req.body.side || ""
    ).toLowerCase();

    const amount = Number(req.body.amount);

    if (!getMarket(symbol)) {
      return res.status(400).json({
        message: "Unsupported market.",
      });
    }

    if (!["buy", "sell"].includes(side)) {
      return res.status(400).json({
        message: "Position side must be buy or sell.",
      });
    }

    if (!validAmount(amount)) {
      return res.status(400).json({
        message: "Enter a valid virtual trading amount.",
      });
    }

    const entryPrice = await getMarketPrice(symbol);
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const walletResult = await client.query(
        `SELECT balance
         FROM wallets
         WHERE user_id = $1
         FOR UPDATE`,
        [req.user.id]
      );

      if (!walletResult.rows.length) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          message: "Wallet not found.",
        });
      }

      const balance = Number(walletResult.rows[0].balance);

      if (amount > balance) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          message: "Insufficient virtual funds.",
        });
      }

      const newBalance = roundMoney(balance - amount);

      await client.query(
        `UPDATE wallets
         SET balance = $1
         WHERE user_id = $2`,
        [newBalance, req.user.id]
      );

      const positionResult = await client.query(
        `INSERT INTO trading_positions
         (user_id, symbol, side, stake, entry_price, status)
         VALUES ($1, $2, $3, $4, $5, 'open')
         RETURNING *`,
        [
          req.user.id,
          symbol,
          side,
          amount,
          entryPrice,
        ]
      );

      await client.query(
        `INSERT INTO transactions
         (user_id, type, amount, description)
         VALUES ($1, 'trade_open', $2, $3)`,
        [
          req.user.id,
          amount,
          `${side.toUpperCase()} ${symbol} simulated position opened.`,
        ]
      );

      await client.query(
        `INSERT INTO activity_logs
         (user_id, action, details)
         VALUES ($1, $2, $3)`,
        [
          req.user.id,
          "TRADE_OPENED",
          `${side.toUpperCase()} ${symbol}, stake ${amount} virtual USD`,
        ]
      );

      await client.query("COMMIT");

      res.status(201).json({
        message: `${side.toUpperCase()} position opened successfully.`,
        position: positionResult.rows[0],
        walletBalance: newBalance,
        mode: "virtual-funds",
        realMoneyTrading: false,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  })
);

// ==================================================
// OPEN POSITIONS WITH LIVE P/L
// ==================================================

app.get(
  "/api/trading/positions",
  requireAuth,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT *
       FROM trading_positions
       WHERE user_id = $1
       AND status = 'open'
       ORDER BY opened_at DESC`,
      [req.user.id]
    );

    const positions = await Promise.all(
      result.rows.map(async (position) => {
        try {
          const currentPrice = await getMarketPrice(
            position.symbol
          );

          const profitLoss = calculateProfitLoss(
            position.side,
            Number(position.entry_price),
            currentPrice,
            Number(position.stake)
          );

          return {
            ...position,
            current_price: currentPrice,
            profit_loss: profitLoss,
            price_available: true,
            stale: isPriceStale(position.symbol),
          };
        } catch (error) {
          console.error(
            "POSITION PRICE ERROR:",
            error.message
          );

          return {
            ...position,
            current_price: null,
            profit_loss: null,
            price_available: false,
            stale: false,
          };
        }
      })
    );

    res.json({
      positions,
      mode: "virtual-funds",
    });
  })
);

// ==================================================
// CLOSE SIMULATED POSITION
// ==================================================

app.post(
  "/api/trading/close/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const positionId = Number(req.params.id);

    if (!Number.isInteger(positionId) || positionId <= 0) {
      return res.status(400).json({
        message: "Invalid position ID.",
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const positionResult = await client.query(
        `SELECT *
         FROM trading_positions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [positionId, req.user.id]
      );

      if (!positionResult.rows.length) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          message: "Position not found.",
        });
      }

      const position = positionResult.rows[0];

      if (position.status !== "open") {
        await client.query("ROLLBACK");

        return res.status(400).json({
          message: "This position is already closed.",
        });
      }

      const exitPrice = await getMarketPrice(position.symbol);
      const stake = Number(position.stake);

      const profitLoss = calculateProfitLoss(
        position.side,
        Number(position.entry_price),
        exitPrice,
        stake
      );

      const returnedAmount = roundMoney(
        stake + profitLoss
      );

      const walletResult = await client.query(
        `SELECT balance
         FROM wallets
         WHERE user_id = $1
         FOR UPDATE`,
        [req.user.id]
      );

      if (!walletResult.rows.length) {
        throw new Error("Wallet not found.");
      }

      const newBalance = roundMoney(
        Number(walletResult.rows[0].balance) +
          returnedAmount
      );

      await client.query(
        `UPDATE trading_positions
         SET status = 'closed',
             exit_price = $1,
             profit_loss = $2,
             closed_at = CURRENT_TIMESTAMP
         WHERE id = $3 AND user_id = $4`,
        [
          exitPrice,
          profitLoss,
          positionId,
          req.user.id,
        ]
      );

      await client.query(
        `UPDATE wallets
         SET balance = $1
         WHERE user_id = $2`,
        [newBalance, req.user.id]
      );

      await client.query(
        `INSERT INTO transactions
         (user_id, type, amount, description)
         VALUES ($1, 'trade_close', $2, $3)`,
        [
          req.user.id,
          returnedAmount,
          `Position #${positionId} closed. P/L: ${profitLoss} virtual USD.`,
        ]
      );

      await client.query(
        `INSERT INTO activity_logs
         (user_id, action, details)
         VALUES ($1, $2, $3)`,
        [
          req.user.id,
          "TRADE_CLOSED",
          `Position #${positionId}, P/L: ${profitLoss} virtual USD`,
        ]
      );

      await client.query("COMMIT");

      res.json({
        message: "Position closed successfully.",
        positionId,
        symbol: position.symbol,
        side: position.side,
        entryPrice: Number(position.entry_price),
        exitPrice,
        stake,
        profitLoss,
        returnedAmount,
        walletBalance: newBalance,
        mode: "virtual-funds",
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  })
);

// ==================================================
// TRADING HISTORY
// ==================================================

app.get(
  "/api/trading/history",
  requireAuth,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT *
       FROM trading_positions
       WHERE user_id = $1
       ORDER BY opened_at DESC
       LIMIT 100`,
      [req.user.id]
    );

    res.json({
      history: result.rows,
      mode: "virtual-funds",
    });
  })
);

// ==================================================
// TRANSACTIONS
// ==================================================

app.get(
  "/api/transactions",
  requireAuth,
  asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT id, type, amount, description, created_at
       FROM transactions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 100`,
      [req.user.id]
    );

    res.json({
      transactions: result.rows,
    });
  })
);

// ==================================================
// ADMIN DASHBOARD
// ==================================================

app.get(
  "/api/admin/dashboard",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const users = await pool.query(
      "SELECT COUNT(*) AS total FROM users"
    );

    const wallets = await pool.query(
      "SELECT COALESCE(SUM(balance), 0) AS total FROM wallets"
    );

    const transactions = await pool.query(
      "SELECT COUNT(*) AS total FROM transactions"
    );

    const activeUsers = await pool.query(
      "SELECT COUNT(*) AS total FROM users WHERE status = 'active'"
    );

    const openPositions = await pool.query(
      "SELECT COUNT(*) AS total FROM trading_positions WHERE status = 'open'"
    );

    res.json({
      totalUsers: Number(users.rows[0].total),
      totalWallets: Number(wallets.rows[0].total),
      totalTransactions: Number(transactions.rows[0].total),
      activeUsers: Number(activeUsers.rows[0].total),
      openPositions: Number(openPositions.rows[0].total),
    });
  })
);

// ==================================================
// ADMIN USER MANAGEMENT
// ==================================================

app.get(
  "/api/admin/users",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        u.id,
        u.full_name,
        u.email,
        u.role,
        u.status,
        u.created_at,
        COALESCE(w.balance, 0) AS balance
      FROM users u
      LEFT JOIN wallets w ON w.user_id = u.id
      ORDER BY u.created_at DESC
    `);

    res.json({
      users: result.rows,
    });
  })
);

app.patch(
  "/api/admin/users/:id/status",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const userId = Number(req.params.id);
    const { status } = req.body;

    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({
        message: "Invalid user ID.",
      });
    }

    if (!["active", "blocked"].includes(status)) {
      return res.status(400).json({
        message: "Status must be active or blocked.",
      });
    }

    if (userId === Number(req.user.id)) {
      return res.status(400).json({
        message: "You cannot change your own account status.",
      });
    }

    const result = await pool.query(
      `UPDATE users
       SET status = $1
       WHERE id = $2
       RETURNING id, full_name, email, role, status`,
      [status, userId]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        message: "User not found.",
      });
    }

    await logActivity(
      req.user.id,
      "USER_STATUS_CHANGED",
      `User ${userId} status changed to ${status}.`
    );

    res.json({
      message: "User status updated.",
      user: result.rows[0],
    });
  })
);

// ==================================================
// ADMIN ACTIVITY LOGS
// ==================================================

app.get(
  "/api/admin/activity",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        a.id,
        a.user_id,
        a.action,
        a.details,
        a.created_at,
        u.full_name,
        u.email
      FROM activity_logs a
      LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.created_at DESC
      LIMIT 200
    `);

    res.json({
      activities: result.rows,
    });
  })
);

// ==================================================
// NOT FOUND
// ==================================================

app.use((req, res) => {
  res.status(404).json({
    message: "API endpoint not found.",
    path: req.originalUrl,
  });
});

// ==================================================
// ERROR HANDLER
// ==================================================

app.use((error, req, res, next) => {
  console.error("SERVER ERROR:", error);

  if (res.headersSent) {
    return next(error);
  }

  const message =
    error.message || "Unexpected server error.";

  const isMarketError =
    /Twelve Data|market data|market price|market symbol|candle|interval|provider/i.test(
      message
    );

  if (isMarketError) {
    return res.status(503).json({
      message,
      provider: "Twelve Data",
      retryAfter: isProviderCoolingDown()
        ? getCooldownSeconds()
        : null,
    });
  }

  if (message.includes("CORS")) {
    return res.status(403).json({
      message: "Frontend origin is not allowed.",
    });
  }

  res.status(500).json({
    message: "An unexpected server error occurred.",
  });
});

// ==================================================
// STARTUP AND VERCEL EXPORT
// ==================================================

async function startServer() {
  try {
    await ensureDatabase();

    app.listen(PORT, () => {
      console.log("--------------------------------");
      console.log("       COINPULSE BACKEND");
      console.log("--------------------------------");
      console.log(`Server running on port ${PORT}`);
      console.log("Database connected");
      console.log(
        "Twelve Data configured:",
        Boolean(TWELVE_DATA_API_KEY)
      );
      console.log("Price cache: 5 minutes");
      console.log("Candle cache: 5 minutes");
      console.log("Duplicate request protection enabled");
      console.log("429 cooldown protection enabled");
      console.log("Virtual paper trading enabled");
      console.log("Free simulator access enabled");
      console.log("Subscription system enabled");
      console.log("Real-money trading disabled");
      console.log("--------------------------------");
    });
  } catch (error) {
    console.error("DATABASE STARTUP ERROR:", error);
    process.exitCode = 1;
  }
}

// Local development starts a normal HTTP server.
// Vercel imports the Express app without starting app.listen().
if (require.main === module) {
  startServer();
}

module.exports = app;
