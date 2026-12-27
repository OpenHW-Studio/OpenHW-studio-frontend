import { useEffect, useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "../../context/AuthContext.jsx";
import { loginUser } from "../../services/authService.js";
import { Mail, Lock, Eye, EyeOff, ChevronLeft } from "lucide-react";
import AuthLeftShowcase from "./AuthLeftShowcase.jsx";

const lastUsedLogin = localStorage.getItem("lastUsedLogin");

export default function UserLoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, logout, isAuthenticated, user } = useAuth();
  const [formData, setFormData] = useState({ email: "", password: "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [wrongPortalRole, setWrongPortalRole] = useState(null);
  const [wrongPortalWarning, setWrongPortalWarning] = useState(null); // set when already-logged-in student/teacher visits /login

  const searchParams = new URLSearchParams(location.search);
  const from = location.state?.from || searchParams.get("returnTo") || searchParams.get("from") || null;

  // ─── Catch redirect error parameters (e.g. from Google OAuth role mismatch) ──
  useEffect(() => {
    const errorParam = searchParams.get("error");
    const regRole = searchParams.get("registeredRole");
    if (errorParam) {
      setError(decodeURIComponent(errorParam));
      if (regRole) setWrongPortalRole(regRole);
    }
  }, [location.search]);

  const handleRedirect = (userRole, userStatus) => {
    if (userStatus === 'pending_deletion' || user?.status === 'pending_deletion') {
      navigate('/reactivate');
      return;
    }
    // 1. If returning to a previous page (e.g. /feedback, /bugs, /simulator), go there directly
    if (from) {
      navigate(from);
      return;
    }
    // 2. Direct login: route directly to their authentic dashboard according to their role
    if (userRole === "teacher") {
      navigate('/teacher/dashboard');
    } else if (userRole === "student") {
      navigate('/student/dashboard');
    } else {
      navigate('/user/dashboard');
    }
  };

  // ─── Already authenticated guard ────────────────────────────────────────────
  // This is the User Node portal — only 'user' role belongs here.
  // If a student/teacher visits /login while already authenticated,
  // show a clear warning. Do NOT silently redirect.
  useEffect(() => {
    if (!isAuthenticated) return;

    const dbRole = user?.role;

    if (user?.status === 'pending_deletion') {
      navigate('/reactivate');
      return;
    }

    if (dbRole === 'user' || dbRole === 'admin') {
      handleRedirect(dbRole, user?.status);
    } else {
      setWrongPortalWarning(dbRole);
      setError(`This account is registered as a "${dbRole}". The User Node portal is only for regular user accounts. Please log out or switch to your dashboard.`);
    }
  }, [isAuthenticated, user?.role, user?.status]);

  const handleInputChange = (e) => {
    const value = e.target.type === 'email' ? e.target.value.trim() : e.target.value;
    setFormData((prev) => ({ ...prev, [e.target.name]: value }));
  };

  // ─── Email / Password login ───────────────────────────────────────────────
  const handleUserLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setWrongPortalRole(null);
    setWrongPortalWarning(null);

    try {
      const data = await loginUser({ ...formData, role: 'user' });
      login(data.token, data.user);
      localStorage.setItem('lastUsedLogin', 'email');
      handleRedirect(data.user?.role, data.user?.status);
    } catch (err) {
      if (err.registeredRole) setWrongPortalRole(err.registeredRole);
      setError(err.message || 'Invalid email or password.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleRedirect = () => {
    localStorage.setItem("lastUsedLogin", "google");
    localStorage.setItem("authRedirectPath", from || "/user/dashboard");
    const baseUrl =
      import.meta.env.VITE_API_BASE_URL || "/api";
    window.location.href =
      baseUrl.replace("/api", "") +
      "/auth/google?role=user&origin=" +
      encodeURIComponent(window.location.origin);
  };

  return (
    <div className="auth-hardware-screen">
      <div className="auth-hardware-frame">
        {/* Left Panel: CPU & Telemetry */}
        <AuthLeftShowcase />

        {/* Right Panel: User Login Form */}
        <section className="auth-hardware-panel">
          <div className="hardware-panel-container">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", marginBottom: "20px" }}>
              <button
                type="button"
                onClick={() => (window.history.length > 1 ? navigate(-1) : navigate("/"))}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "6px 10px",
                  borderRadius: "8px",
                  border: "1px solid rgba(148, 163, 184, 0.35)",
                  background: "transparent",
                  color: "#64748b",
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <span>← Back</span>
              </button>
              <button
                type="button"
                onClick={() => navigate("/")}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "6px 10px",
                  borderRadius: "8px",
                  border: "1px solid rgba(148, 163, 184, 0.35)",
                  background: "transparent",
                  color: "#64748b",
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <span>Home</span>
              </button>
            </div>

            <header className="hardware-panel__header">
              <h2>USER NODE LOGIN</h2>
              <p>Initialize your credentials to access your personal dashboard.</p>
            </header>

            <form className="hardware-form" onSubmit={handleUserLogin}>
              <label className="hardware-field">
                <span className="hardware-label">
                  [NET_NODE // EMAIL_ADDRESS]
                  {lastUsedLogin === "email" && (
                    <span
                      style={{
                        marginLeft: "8px",
                        fontSize: "9px",
                        background: "#dbeafe",
                        color: "#2563eb",
                        padding: "1px 4px",
                        borderRadius: "2px",
                        fontFamily: "monospace"
                      }}
                    >
                      LAST USED
                    </span>
                  )}
                </span>
                <input
                  type="email"
                  name="email"
                  value={formData.email}
                  onChange={handleInputChange}
                  required
                  placeholder="e.g. you@example.com"
                  className="hardware-input hardware-input--email"
                />
              </label>

              <label className="hardware-field">
                <span className="hardware-label">[CRYPT_KEY // PASSWORD]</span>
                <div className="hardware-input-wrapper">
                  <input
                    type={showPassword ? "text" : "password"}
                    name="password"
                    value={formData.password}
                    onChange={handleInputChange}
                    required
                    placeholder="••••••••••••"
                    className="hardware-input hardware-input--password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="hardware-input-toggle"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
                <div style={{ textAlign: "right", marginTop: "4px" }}>
                  <Link
                    to="/forgot-password"
                    style={{
                      fontSize: "11px",
                      fontFamily: "monospace",
                      color: "#2563eb",
                      textDecoration: "none"
                    }}
                  >
                    [ FORGOT CRYPT_KEY? ]
                  </Link>
                </div>
              </label>

              {error && (
                <div className="auth-form__error" style={{ lineHeight: "1.5" }}>
                  <div>{error}</div>
                  {wrongPortalRole && (
                    <div style={{ marginTop: "10px" }}>
                      <Link
                        to={`/classroom/signin?role=${wrongPortalRole}`}
                        style={{
                          color: "#38bdf8",
                          textDecoration: "underline",
                          fontWeight: "bold",
                          fontSize: "12px",
                        }}
                      >
                        → Go to Classroom portal as {wrongPortalRole}
                      </Link>
                    </div>
                  )}
                  {wrongPortalWarning && (
                    <div style={{ marginTop: "10px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        onClick={() => navigate(`/${wrongPortalWarning}/dashboard`)}
                        className="hardware-submit-btn"
                        style={{ flex: 1, padding: "8px", fontSize: "11px", background: "#0284c7", margin: 0 }}
                      >
                        Go to {wrongPortalWarning} Dashboard
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await logout();
                          setWrongPortalWarning(null);
                          setError('');
                        }}
                        className="hardware-alt-btn"
                        style={{ flex: 1, padding: "8px", fontSize: "11px", borderColor: "#ef4444", color: "#ef4444", margin: 0 }}
                      >
                        Log Out of Session
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="hardware-submit-btn"
              >
                {loading ? "Authenticating..." : "AUTHENTICATE USER NODE ⚡"}
              </button>
            </form>

            <div
              className="auth-divider"
              style={{
                color: "#64748b",
                borderColor: "#e2e8f0",
                fontFamily: "monospace",
                fontSize: "11px",
                margin: "16px 0"
              }}
            >
              <span>or continue with</span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "10px"
              }}
            >
              <button
                type="button"
                onClick={handleGoogleRedirect}
                disabled={loading}
                className="hardware-alt-btn"
                style={{ margin: 0, width: "100%" }}
              >
                Google {lastUsedLogin === "google" && " (Last)"}
              </button>

              <button
                type="button"
                onClick={() => {
                  if (from) navigate(from);
                  else navigate("/simulator");
                }}
                className="hardware-alt-btn"
                style={{ margin: 0, width: "100%" }}
              >
                Guest Session
              </button>
            </div>



            <p className="hardware-panel__footer" style={{ marginTop: "20px" }}>
              Don't have a user account? <Link to="/signup">Create one</Link>
            </p>
            <p className="hardware-panel__footer" style={{ marginTop: "8px" }}>
              Want a classroom account?{" "}
              <Link to="/classroom/signin">Classroom Login</Link>
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
