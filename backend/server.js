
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
  console.error("ERROR: JWT_SECRET and DATABASE_URL are required.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl:
    process.env.DATABASE_SSL === "true"
      ? { rejectUnauthorized: false }
      : undefined,
});

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
  })
);

app.use(express.json({ limit: "20kb" }));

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

const PRICE_CACHE_DURATION = 60000;
const CANDLE_CACHE_DURATION = 30000;

const priceCache = new Map();
const candleCache = new Map();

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
// HELPERS
// ==================================================

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const createToken = (user) =>
  jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: "7d" });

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

// ==================================================
// TWELVE DATA: LIVE PRICE
// ==================================================

async function getMarketPrice(symbol) {
  if (!TWELVE_DATA_API_KEY) {
    throw new Error("Market data API key is not configured.");
  }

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

  const url = new URL("https://api.twelvedata.com/price");

  url.searchParams.set("symbol", market.symbol);
  url.searchParams.set("apikey", TWELVE_DATA_API_KEY);

  const response = await fetch(url);
  const responseText = await response.text();

  let data;

  try {
    data = JSON.parse(responseText);
  } catch {
    throw new Error(
      "Market data provider returned an invalid response."
    );
  }

  if (!response.ok) {
    throw new Error(
      `Market data provider returned HTTP ${response.status}.`
    );
  }

  if (data.status === "error" || data.price == null) {
    throw new Error(
      data.message || "Unable to retrieve this market price."
    );
  }

  const price = Number(data.price);

  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("Invalid market price received.");
  }

  priceCache.set(market.symbol, {
    price,
    timestamp: Date.now(),
  });

  return price;
}

// ==================================================
// TWELVE DATA: HISTORICAL CANDLESTICKS
// ==================================================

async function getMarketCandles(
  symbol,
  interval = "1min",
  outputsize = 100
) {
  if (!TWELVE_DATA_API_KEY) {
    throw new Error("Market data API key is not configured.");
  }

  const market = getMarket(symbol);

  if (!market) {
    throw new Error("Unsupported market symbol.");
  }

  if (!ALLOWED_INTERVALS.includes(interval)) {
    throw new Error("Unsupported candle interval.");
  }

  const cacheKey = `${market.symbol}:${interval}:${outputsize}`;
  const cached = candleCache.get(cacheKey);

  if (
    cached &&
    Date.now() - cached.timestamp < CANDLE_CACHE_DURATION
  ) {
    return cached.candles;
  }

  const url = new URL(
    "https://api.twelvedata.com/time_series"
  );

  url.searchParams.set("symbol", market.symbol);
  url.searchParams.set("interval", interval);
  url.searchParams.set("outputsize", String(outputsize));
  url.searchParams.set("timezone", "UTC");
  url.searchParams.set("order", "ASC");
  url.searchParams.set("apikey", TWELVE_DATA_API_KEY);

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error("Market data provider is unavailable.");
  }

  const data = await response.json();

  if (data.status === "error" || !Array.isArray(data.values)) {
    throw new Error(
      data.message || "Unable to retrieve historical candle data."
    );
  }

  const candles = data.values
    .map((item) => {
      const datetime = String(item.datetime);

      const normalizedDate = datetime.includes("T")
        ? datetime
        : datetime.replace(" ", "T");

      const time = Math.floor(
        Date.parse(
          normalizedDate.endsWith("Z")
            ? normalizedDate
            : `${normalizedDate}Z`
        ) / 1000
      );

      const open = Number(item.open);
      const high = Number(item.high);
      const low = Number(item.low);
      const close = Number(item.close);

      if (
        !Number.isFinite(time) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close) ||
        Math.min(open, high, low, close) <= 0 ||
        high < Math.max(open, close, low) ||
        low > Math.min(open, close, high)
      ) {
        return null;
      }

      return {
        time,
        open,
        high,
        low,
        close,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.time - b.time);

  if (!candles.length) {
    throw new Error("No valid candle data was returned.");
  }

  candleCache.set(cacheKey, {
    candles,
    timestamp: Date.now(),
  });

  return candles;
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
// DATABASE SETUP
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

    CREATE TABLE IF NOT EXISTS simulator_access (
      user_id INTEGER PRIMARY KEY
        REFERENCES users(id) ON DELETE CASCADE,
      status VARCHAR(20) NOT NULL DEFAULT 'locked'
        CHECK (status IN ('active', 'locked')),
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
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
    UPDATE users SET role = 'user'
    WHERE role IS NULL OR TRIM(role) = '';

    UPDATE users SET status = 'active'
    WHERE status IS NULL OR TRIM(status) = '';
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique_idx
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

  // Existing users without an access record retain initial access.
  // Existing locked/active records are not overwritten.
  await pool.query(`
    INSERT INTO simulator_access (user_id, status)
    SELECT id, 'active'
    FROM users
    ON CONFLICT (user_id) DO NOTHING;
  `);

  console.log("DATABASE TABLES READY");
  console.log("TRADING TABLES READY");
  console.log("SIMULATOR ACCESS TABLE READY");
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

  let decoded;

  try {
    decoded = jwt.verify(
      header.split(" ")[1],
      JWT_SECRET
    );
  } catch {
    return res.status(401).json({
      message: "Invalid or expired session.",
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
// SIMULATOR ACCESS MIDDLEWARE
// ==================================================

const requireSimulatorAccess = asyncHandler(
  async (req, res, next) => {
    // Administrators always have simulator access.
    if (req.user.role === "admin") {
      return next();
    }

    const result = await pool.query(
      `SELECT status
       FROM simulator_access
       WHERE user_id = $1`,
      [req.user.id]
    );

    if (
      !result.rows.length ||
      result.rows[0].status !== "active"
    ) {
      return res.status(403).json({
        message: "Your simulator access is locked. Please contact an administrator.",
        status: "locked",
      });
    }

    next();
  }
);

// ==================================================
// HEALTH CHECK
// ==================================================

app.get("/", (req, res) => {
  res.json({
    message: "CoinPulse API is running.",
    mode: "Educational paper trading",
    realMoneyTrading: false,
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
      mode: "paper-trading",
    });
  })
);

// ==================================================
// AUTHENTICATION ROUTES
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

    const normalizedEmail = String(email)
      .trim()
      .toLowerCase();

    const existing = await pool.query(
      "SELECT id FROM users WHERE LOWER(email) = $1",
      [normalizedEmail]
    );

    if (existing.rows.length) {
      return res.status(409).json({
        message: "Email already registered.",
      });
    }

    const passwordHash = await bcrypt.hash(
      password,
      12
    );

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
        `INSERT INTO wallets
         (user_id, balance, currency)
         VALUES ($1, 10000, 'USD')`,
        [user.id]
      );

      // NEW USERS START LOCKED.
      // An administrator must activate simulator access.
      await client.query(
        `INSERT INTO simulator_access
         (user_id, status)
         VALUES ($1, 'locked')`,
        [user.id]
      );

      await client.query(
        `INSERT INTO activity_logs
         (user_id, action, details)
         VALUES ($1, $2, $3)`,
        [
          user.id,
          "REGISTER",
          "New account created. Simulator access is awaiting administrator approval.",
        ]
      );

      await client.query("COMMIT");

      res.status(201).json({
        message: "Account created successfully. Simulator access is awaiting administrator approval.",
        token: createToken(user),
        user: safeUser(user),
        simulatorAccess: "locked",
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

    await logActivity(
      user.id,
      "LOGIN",
      "User logged in."
    );

    let simulatorAccess = "active";

    if (user.role !== "admin") {
      const accessResult = await pool.query(
        `SELECT status
         FROM simulator_access
         WHERE user_id = $1`,
        [user.id]
      );

      simulatorAccess =
        accessResult.rows[0]?.status || "locked";
    }

    res.json({
      message: "Login successful.",
      token: createToken(user),
      user: safeUser(user),
      simulatorAccess,
    });
  })
);

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({
    user: safeUser(req.user),
  });
});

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
      [
        String(fullName).trim(),
        req.user.id,
      ]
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
    });
  })
);

// ==================================================
// MARKET ROUTES
// ALL REQUIRE AUTHENTICATION AND ACTIVE ACCESS
// ==================================================

app.get(
  "/api/markets",
  requireAuth,
  requireSimulatorAccess,
  asyncHandler(async (req, res) => {
    const results = await Promise.all(
      MARKETS.map(async (market) => {
        try {
          const price = await getMarketPrice(
            market.symbol
          );

          return {
            ...market,
            price,
            available: true,
          };
        } catch (error) {
          return {
            ...market,
            price: null,
            available: false,
            message: error.message,
          };
        }
      })
    );

    res.json({
      markets: results,
      provider: "Twelve Data",
      mode: "live-market-data-paper-trading",
      timestamp: new Date().toISOString(),
    });
  })
);

app.get(
  "/api/markets/price",
  requireAuth,
  requireSimulatorAccess,
  asyncHandler(async (req, res) => {
    const market = getMarket(req.query.symbol);

    if (!market) {
      return res.status(400).json({
        message: "Unsupported market symbol.",
        supportedMarkets: MARKETS.map(
          (item) => item.symbol
        ),
      });
    }

    const price = await getMarketPrice(
      market.symbol
    );

    res.json({
      symbol: market.symbol,
      name: market.name,
      price,
      timestamp: new Date().toISOString(),
      provider: "Twelve Data",
    });
  })
);

// ==================================================
// CANDLESTICK API
// ==================================================

app.get(
  "/api/markets/candles",
  requireAuth,
  requireSimulatorAccess,
  asyncHandler(async (req, res) => {
    const symbol = String(
      req.query.symbol || ""
    ).toUpperCase();

    const interval = String(
      req.query.interval || "1min"
    );

    const outputsize = Math.min(
      Math.max(
        Number(req.query.outputsize) || 100,
        10
      ),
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
      timestamp: new Date().toISOString(),
      mode: "live-market-data-paper-trading",
    });
  })
);

// ==================================================
// OPEN SIMULATED BUY / SELL POSITION
// ==================================================

app.post(
  "/api/trading/open",
  requireAuth,
  requireSimulatorAccess,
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

      const balance = Number(
        walletResult.rows[0].balance
      );

      if (amount > balance) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          message: "Insufficient virtual funds.",
        });
      }

      const newBalance = roundMoney(
        balance - amount
      );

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
  requireSimulatorAccess,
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
          };
        } catch {
          return {
            ...position,
            current_price: null,
            profit_loss: null,
            price_available: false,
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
  requireSimulatorAccess,
  asyncHandler(async (req, res) => {
    const positionId = Number(req.params.id);

    if (
      !Number.isInteger(positionId) ||
      positionId <= 0
    ) {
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

      const exitPrice = await getMarketPrice(
        position.symbol
      );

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
  requireSimulatorAccess,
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
      totalTransactions: Number(
        transactions.rows[0].total
      ),
      activeUsers: Number(activeUsers.rows[0].total),
      openPositions: Number(
        openPositions.rows[0].total
      ),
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

    if (
      !Number.isInteger(userId) ||
      userId <= 0
    ) {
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
// SIMULATOR ACCESS
// ==================================================

// Get the current user's simulator access.
app.get(
  "/api/subscription",
  requireAuth,
  asyncHandler(async (req, res) => {
    if (req.user.role === "admin") {
      return res.json({
        status: "active",
        mode: "paper-trading",
        message: "Administrator access is active.",
      });
    }

    const result = await pool.query(
      `SELECT status, updated_at
       FROM simulator_access
       WHERE user_id = $1`,
      [req.user.id]
    );

    res.json({
      status: result.rows[0]?.status || "locked",
      updatedAt: result.rows[0]?.updated_at || null,
      mode: "paper-trading",
      message:
        result.rows[0]?.status === "active"
          ? "Your simulator access is active."
          : "Your simulator access is awaiting administrator approval.",
    });
  })
);

// Admin: list simulator access records.
app.get(
  "/api/admin/subscriptions",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await pool.query(`
      SELECT
        u.id,
        u.full_name,
        u.email,
        u.role,
        u.status AS account_status,
        u.created_at,
        COALESCE(sa.status, 'locked') AS status,
        sa.updated_at
      FROM users u
      LEFT JOIN simulator_access sa
        ON sa.user_id = u.id
      ORDER BY u.created_at DESC
    `);

    res.json({
      subscriptions: result.rows,
    });
  })
);

// Admin: activate or lock simulator access.
app.patch(
  "/api/admin/subscriptions/:id",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const userId = Number(req.params.id);
    const { status } = req.body;

    if (
      !Number.isInteger(userId) ||
      userId <= 0
    ) {
      return res.status(400).json({
        message: "Invalid user ID.",
      });
    }

    if (!["active", "locked"].includes(status)) {
      return res.status(400).json({
        message: "Status must be active or locked.",
      });
    }

    if (userId === Number(req.user.id)) {
      return res.status(400).json({
        message: "You cannot change your own simulator access.",
      });
    }

    const result = await pool.query(
      `INSERT INTO simulator_access (user_id, status)
       SELECT id, $2
       FROM users
       WHERE id = $1
       ON CONFLICT (user_id)
       DO UPDATE SET
         status = EXCLUDED.status,
         updated_at = CURRENT_TIMESTAMP
       RETURNING user_id, status, updated_at`,
      [userId, status]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        message: "User not found.",
      });
    }

    await logActivity(
      req.user.id,
      "SIMULATOR_ACCESS_CHANGED",
      `User ${userId} simulator access changed to ${status}.`
    );

    res.json({
      message:
        status === "active"
          ? "Simulator access activated successfully."
          : "Simulator access locked successfully.",
      access: result.rows[0],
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

  const message = error.message || "Unexpected server error.";

  if (
    message.includes("Market data") ||
    message.includes("market price") ||
    message.includes("market symbol") ||
    message.includes("Twelve Data") ||
    message.includes("candle") ||
    message.includes("interval")
  ) {
    return res.status(503).json({ message });
  }

  res.status(500).json({
    message: "An unexpected server error occurred.",
  });
});

// ==================================================
// START SERVER
// ==================================================

async function startServer() {
  try {
    await initializeDatabase();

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
      console.log("Live market data enabled");
      console.log("Historical candles enabled");
      console.log("Virtual paper trading enabled");
      console.log("New user simulator access: LOCKED");
      console.log("Admin simulator access management enabled");
      console.log("Real-money trading disabled");
      console.log("Price cache duration: 60 seconds");
      console.log("--------------------------------");
    });
  } catch (error) {
    console.error("DATABASE STARTUP ERROR:", error);
    process.exit(1);
  }
}

startServer();
