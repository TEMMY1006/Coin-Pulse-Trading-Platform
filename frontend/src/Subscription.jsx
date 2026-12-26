
import React, { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import {
  LockKeyhole,
  ShieldCheck,
  LoaderCircle,
  CheckCircle2,
  RefreshCw,
  Clock,
  ArrowRight
} from "lucide-react";

export function AccessPending({ api }) {
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");
  const navigate = useNavigate();

  async function loadStatus() {
    try {
      setStatus("loading");
      setError("");

      const result = await api("/subscription");
      setStatus(result?.status === "active" ? "active" : "locked");
    } catch (err) {
      setError(err.message || "Unable to check your access.");
      setStatus("error");
    }
  }

  useEffect(() => {
    loadStatus();
  }, []);

  return (
    <div className="subscription-page">
      <div className="page-title">
        <div>
          <h1>Account Access</h1>
          <p>Your CoinPulse simulator access status.</p>
        </div>
      </div>

      <section className="panel subscription-card">
        <div className="subscription-icon">
          {status === "active" ? (
            <CheckCircle2 size={32} />
          ) : status === "loading" ? (
            <LoaderCircle size={32} className="access-spinner" />
          ) : (
            <LockKeyhole size={32} />
          )}
        </div>

        <span className="eyebrow">COINPULSE ACCESS</span>

        <h2>
          {status === "loading"
            ? "Checking your access..."
            : status === "active"
              ? "Your access is approved"
              : status === "locked"
                ? "Awaiting administrator approval"
                : "Unable to check access"}
        </h2>

        <p>
          {status === "active"
            ? "Your account is approved. You can now enter the CoinPulse educational simulator."
            : status === "locked"
              ? "Your account has been created successfully, but simulator access is currently locked. An administrator must approve your account before you can continue."
              : error}
        </p>

        {status === "active" && (
          <div className="subscription-status active">
            <CheckCircle2 size={17} />
            Approved
          </div>
        )}

        {status === "locked" && (
          <div className="subscription-status locked">
            <Clock size={17} />
            Pending approval
          </div>
        )}

        {status === "active" ? (
          <button
            className="primary-button subscription-refresh"
            onClick={() => navigate("/dashboard")}
          >
            Enter CoinPulse
            <ArrowRight size={17} />
          </button>
        ) : (
          <button
            className="primary-button subscription-refresh"
            onClick={loadStatus}
            disabled={status === "loading"}
          >
            <RefreshCw size={16} />
            {status === "loading" ? "Checking..." : "Check access again"}
          </button>
        )}
      </section>

      <section className="panel subscription-information">
        <div className="panel-heading">
          <div>
            <h3>About account approval</h3>
            <p>What happens next?</p>
          </div>
          <ShieldCheck size={22} />
        </div>

        <div className="subscription-feature">
          <CheckCircle2 size={18} />
          <span>Your account has been created.</span>
        </div>

        <div className="subscription-feature">
          <CheckCircle2 size={18} />
          <span>An administrator reviews and manages access.</span>
        </div>

        <div className="subscription-feature">
          <CheckCircle2 size={18} />
          <span>Approved accounts can access the simulator.</span>
        </div>

        <div className="subscription-feature">
          <CheckCircle2 size={18} />
          <span>The simulator uses virtual funds only.</span>
        </div>

        <div className="subscription-note">
          <Clock size={18} />
          <p>
            You do not need to make a payment to request access.
            Please contact the CoinPulse administrator if you need
            help with your approval.
          </p>
        </div>
      </section>
    </div>
  );
}

export function AccessGate({ api, children }) {
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function checkAccess() {
      try {
        const result = await api("/subscription");

        if (!active) return;

        setStatus(result?.status === "active" ? "active" : "locked");
      } catch (err) {
        if (!active) return;

        setError(err.message || "Unable to check account access.");
        setStatus("error");
      }
    }

    checkAccess();

    return () => {
      active = false;
    };
  }, []);

  if (status === "loading") {
    return (
      <div className="access-message">
        <LoaderCircle size={30} className="access-spinner" />
        <h2>Checking account access</h2>
        <p>Please wait...</p>
      </div>
    );
  }

  if (status === "locked" || status === "error") {
    return <Navigate to="/access-pending" replace />;
  }

  return children;
}

export function AccessAdmin({ api }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updating, setUpdating] = useState(null);

  async function loadUsers() {
    try {
      setLoading(true);
      setError("");

      const result = await api("/admin/subscriptions");

      setUsers(
        Array.isArray(result)
          ? result
          : result.subscriptions || result.users || []
      );
    } catch (err) {
      setError(err.message || "Could not load access records.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadUsers();
  }, []);

  async function changeAccess(userId, status) {
    try {
      setUpdating(userId);
      setError("");

      await api(`/admin/subscriptions/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });

      await loadUsers();
    } catch (err) {
      setError(err.message || "Could not update access.");
    } finally {
      setUpdating(null);
    }
  }

  if (loading) {
    return <p>Loading access records...</p>;
  }

  return (
    <section className="access-admin">
      <div className="access-heading">
        <div>
          <h2>Simulator Access</h2>
          <p>Manage access to the educational paper-trading simulator.</p>
        </div>
        <ShieldCheck size={28} />
      </div>

      {error && <p className="access-error">{error}</p>}

      {users.length === 0 ? (
        <p>No access records were found.</p>
      ) : (
        <div className="access-user-list">
          {users.map((user) => {
            const userId = user.id;
            const name =
              user.full_name || user.fullName || user.name || "User";
            const status = user.status || "locked";

            return (
              <div className="access-user" key={userId}>
                <div>
                  <strong>{name}</strong>
                  <p>{user.email}</p>

                  <span
                    className={
                      status === "active"
                        ? "access-status active"
                        : "access-status locked"
                    }
                  >
                    {status}
                  </span>
                </div>

                <div className="access-actions">
                  <button
                    disabled={updating === userId}
                    onClick={() =>
                      changeAccess(
                        userId,
                        status === "active" ? "locked" : "active"
                      )
                    }
                  >
                    {updating === userId
                      ? "Updating..."
                      : status === "active"
                        ? "Lock"
                        : "Activate"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
