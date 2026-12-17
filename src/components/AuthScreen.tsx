import React, { useEffect, useRef, useState } from "react";
import { DOM } from "../shared/gigmailsData";
import { apiFetch, setAuthToken, type AuthUser } from "../api/client";
import { BrandLogo } from "./BrandLogo";

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [step, setStep] = useState<1 | 2>(1);
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Sign in state
  const [identifier, setIdentifier] = useState("");
  const [resolvedEmail, setResolvedEmail] = useState("");
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmAdminPw, setConfirmAdminPw] = useState("");

  // Sign up state
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [gender, setGender] = useState("");
  const [username, setUsername] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [regPw, setRegPw] = useState("");
  const [regConfirm, setRegConfirm] = useState("");

  const firstInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstInputRef.current?.focus();
  }, [mode, step, needsAdminSetup]);

  const toggleMode = () => {
    setMode((m) => (m === "in" ? "up" : "in"));
    setStep(1);
    setError("");
    setShowPw(false);
    setNeedsAdminSetup(false);
    setPassword("");
    setConfirmAdminPw("");
    setRegPw("");
    setRegConfirm("");
  };

  const handleSubmit = async () => {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (mode === "in" && step === 1) {
        const res = await apiFetch<{
          email: string;
          username: string;
          needsAdminSetup: boolean;
        }>("/api/auth/lookup", {
          method: "POST",
          body: JSON.stringify({ input: identifier }),
        });
        setResolvedEmail(res.email);
        setNeedsAdminSetup(Boolean(res.needsAdminSetup));
        setStep(2);
      } else if (mode === "in" && step === 2) {
        if (needsAdminSetup) {
          const res = await apiFetch<{ token: string; user: AuthUser }>(
            "/api/auth/admin-claim",
            {
              method: "POST",
              body: JSON.stringify({
                email: resolvedEmail,
                password,
                confirm: confirmAdminPw,
              }),
            }
          );
          setAuthToken(res.token);
          onAuthenticated(res.user);
        } else {
          const res = await apiFetch<{ token: string; user: AuthUser }>(
            "/api/auth/login",
            {
              method: "POST",
              body: JSON.stringify({
                email: resolvedEmail,
                password,
              }),
            }
          );
          setAuthToken(res.token);
          onAuthenticated(res.user);
        }
      } else if (mode === "up" && step === 1) {
        if (!firstName.trim()) {
          throw new Error("Enter your first name");
        }
        if (!gender) {
          throw new Error("Select your gender");
        }
        const res = await apiFetch<{ suggestions: string[] }>("/api/auth/suggest", {
          method: "POST",
          body: JSON.stringify({
            firstName: firstName.trim(),
            lastName: lastName.trim(),
          }),
        });
        setSuggestions(res.suggestions || []);
        setStep(2);
      } else {
        const res = await apiFetch<{ token: string; user: AuthUser }>(
          "/api/auth/register",
          {
            method: "POST",
            body: JSON.stringify({
              firstName: firstName.trim(),
              lastName: lastName.trim(),
              gender,
              username: username.trim().toLowerCase(),
              password: regPw,
              confirm: regConfirm,
            }),
          }
        );
        setAuthToken(res.token);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Something went wrong. Please try again."
      );
    } finally {
      setBusy(false);
    }
  };

  let title = "Sign in";
  let subtitle = "to continue to Gigmails";
  if (mode === "in" && step === 2) {
    title = needsAdminSetup ? "Set admin password" : "Welcome";
    subtitle = resolvedEmail;
  } else if (mode === "up" && step === 1) {
    title = "Create your Gigmails Account";
    subtitle = "Everyone can post tasks and take them on. Tell us about you";
  } else if (mode === "up" && step === 2) {
    title = "Choose your address";
    subtitle = "Pick a Gigmails address and password";
  }

  return (
    <div id="auth">
      <div
        className="ac"
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void handleSubmit();
          }
        }}
      >
        <div style={{ display: "flex", justifyContent: "center", marginBottom: "8px" }}>
          <BrandLogo variant="hero" />
        </div>
        <h2>{title}</h2>
        <p style={{ color: "var(--mu)" }}>{subtitle}</p>

        {mode === "in" && step === 1 && (
          <>
            <label className="fl">
              <input
                ref={firstInputRef}
                id="a1"
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder=" "
                autoCapitalize="off"
              />
              <span>Email or username</span>
            </label>
            <small>Use your address, like johndoe{DOM}</small>
          </>
        )}

        {mode === "in" && step === 2 && (
          <>
            {needsAdminSetup && (
              <p style={{ fontSize: "12px", color: "var(--mu)", margin: "6px 0" }}>
                First-run admin setup: create a strong password (8+ chars, letter &amp; number) to claim admin access.
              </p>
            )}
            <label className="fl">
              <input
                ref={firstInputRef}
                id="a1"
                type={showPw ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder=" "
              />
              <span>{needsAdminSetup ? "Create admin password" : "Enter your password"}</span>
            </label>
            {needsAdminSetup && (
              <label className="fl">
                <input
                  id="a2"
                  type={showPw ? "text" : "password"}
                  value={confirmAdminPw}
                  onChange={(e) => setConfirmAdminPw(e.target.value)}
                  placeholder=" "
                />
                <span>Confirm admin password</span>
              </label>
            )}
            <label>
              <input
                type="checkbox"
                id="sp"
                checked={showPw}
                onChange={(e) => setShowPw(e.target.checked)}
              />{" "}
              Show password
            </label>
          </>
        )}

        {mode === "up" && step === 1 && (
          <>
            <label className="fl">
              <input
                ref={firstInputRef}
                id="a1"
                type="text"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder=" "
              />
              <span>First name</span>
            </label>
            <label className="fl">
              <input
                id="a2"
                type="text"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder=" "
              />
              <span>Last name (optional)</span>
            </label>
            <label className="fl">
              <select
                id="a3"
                value={gender}
                onChange={(e) => setGender(e.target.value)}
                style={{
                  width: "100%",
                  padding: "14px",
                  border: "1px solid var(--mu)",
                  borderRadius: "6px",
                  background: "var(--sf)",
                }}
              >
                <option value="">Gender</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
              </select>
            </label>
          </>
        )}

        {mode === "up" && step === 2 && (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <div style={{ flex: 1 }}>
                <label className="fl">
                  <input
                    ref={firstInputRef}
                    id="a1"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder=" "
                    autoCapitalize="off"
                  />
                  <span>Username</span>
                </label>
              </div>
              <b>{DOM}</b>
            </div>
            <small>6–30 letters, numbers or periods</small>
            {suggestions.length > 0 && (
              <div style={{ margin: "8px 0" }}>
                <small>Suggested for you:</small>
                <br />
                {suggestions.map((sg) => (
                  <button
                    key={sg}
                    type="button"
                    className="pill"
                    style={{ margin: "3px" }}
                    onClick={() => {
                      setUsername(sg);
                      firstInputRef.current?.focus();
                    }}
                  >
                    {sg}
                    {DOM}
                  </button>
                ))}
              </div>
            )}
            <label className="fl">
              <input
                id="a2"
                type={showPw ? "text" : "password"}
                value={regPw}
                onChange={(e) => setRegPw(e.target.value)}
                placeholder=" "
              />
              <span>Password</span>
            </label>
            <label className="fl">
              <input
                id="a3"
                type={showPw ? "text" : "password"}
                value={regConfirm}
                onChange={(e) => setRegConfirm(e.target.value)}
                placeholder=" "
              />
              <span>Confirm</span>
            </label>
            <label>
              <input
                type="checkbox"
                id="sp"
                checked={showPw}
                onChange={(e) => setShowPw(e.target.checked)}
              />{" "}
              Show password
            </label>
          </>
        )}

        <p className="er">{error}</p>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <button
            type="button"
            className="btn o"
            id="alt"
            style={{ border: 0 }}
            onClick={toggleMode}
          >
            {mode === "in" ? "Create account" : "Sign in instead"}
          </button>
          <button
            type="button"
            className="btn"
            id="nx"
            disabled={busy}
            onClick={() => void handleSubmit()}
          >
            {mode === "in" && step === 2
              ? needsAdminSetup
                ? "Claim admin"
                : "Sign in"
              : mode === "up" && step === 2
              ? "Create account"
              : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
};
