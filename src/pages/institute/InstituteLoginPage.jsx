import React, { useState, useEffect } from 'react';
import { useNavigate, Link, useLocation } from 'react-router-dom';
import { Building2, Mail, Lock, ShieldCheck, ArrowLeft, RefreshCw, Home } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  loginInstitute,
  googleLoginInstitute,
  verifyInstituteOtp,
} from '../../services/instituteService.js';
import './InstitutePortal.css';

export default function InstituteLoginPage({ onGoogleCredential } = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, isAuthenticated, role } = useAuth();

  const [step, setStep] = useState('credentials'); // 'credentials' | 'otp'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [pendingToken, setPendingToken] = useState('');
  const [emailMasked, setEmailMasked] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    if (isAuthenticated && role === 'institute_admin') {
      navigate('/institute/dashboard', { replace: true });
    }
  }, [isAuthenticated, role, navigate]);

  // Handle Google OAuth redirect params (?error=... or ?otpToken=/pendingToken=...&emailMasked=...)
  // Scrub sensitive params from the URL bar immediately after reading.
  useEffect(() => {
    const params = new URLSearchParams(location.search || '');
    const errParam = params.get('error');
    const otpTok = params.get('otpToken') || params.get('pendingToken');
    const masked = params.get('emailMasked') || '';

    if (errParam) {
      setError(errParam);
    } else if (otpTok) {
      setPendingToken(otpTok);
      setEmailMasked(masked || 'your email');
      setStep('otp');
      setInfo(`A 6-digit verification code was sent to ${masked || 'your email'}.`);
    }

    if (errParam || otpTok || masked) {
      try {
        window.history.replaceState({}, document.title, location.pathname);
      } catch {
        // ignore in restricted environments
      }
    }
  }, [location.pathname, location.search]);

  const handleOtpChallenge = (res) => {
    if (res?.otpRequired && res?.pendingToken) {
      setPendingToken(res.pendingToken);
      setEmailMasked(res.emailMasked || email || 'your email');
      setOtp('');
      setStep('otp');
      setInfo(`A 6-digit verification code was sent to ${res.emailMasked || email || 'your email'}.`);
      return;
    }
    if (res?.token && res?.user) {
      login(res.token, res.user);
      navigate('/institute/dashboard', { replace: true });
    }
  };

  const handleCredentialsSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setInfo('');
    if (!email.trim() || !password) {
      setError('Please enter your institute email and password.');
      return;
    }
    setLoading(true);
    try {
      const res = await loginInstitute({ email: email.trim(), password });
      handleOtpChallenge(res);
    } catch (err) {
      setError(err.message || 'Unable to sign in. Verify your institute credentials.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError('');
    setInfo('');
    if (typeof onGoogleCredential === 'function') {
      setLoading(true);
      try {
        const credential = await onGoogleCredential();
        if (!credential) {
          setError('Google sign-in was cancelled.');
          return;
        }
        const res = await googleLoginInstitute({ credential, idToken: credential });
        handleOtpChallenge(res);
      } catch (err) {
        setError(err.message || 'Google sign-in failed.');
      } finally {
        setLoading(false);
      }
      return;
    }

    const baseUrl = import.meta.env.VITE_API_BASE_URL || '/api';
    const rootUrl = baseUrl.replace(/\/api\/?$/, '');
    localStorage.setItem('authRedirectPath', '/institute/dashboard');
    window.location.href = `${rootUrl}/auth/google?portal=institute&origin=${encodeURIComponent(
      window.location.origin,
    )}`;
  };

  const handleOtpSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setInfo('');
    const cleanOtp = otp.replace(/\D/g, '').slice(0, 6);
    if (cleanOtp.length !== 6) {
      setError('Please enter the 6-digit verification code.');
      return;
    }
    setLoading(true);
    try {
      const res = await verifyInstituteOtp({ pendingToken, otp: cleanOtp });
      if (!res?.token || !res?.user) {
        throw new Error('Verification succeeded but session token was missing.');
      }
      login(res.token, res.user);
      navigate('/institute/dashboard', { replace: true });
    } catch (err) {
      setError(err.message || 'Invalid or expired verification code.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (!email.trim() || !password) {
      setStep('credentials');
      setError('Please re-enter your credentials to request a new OTP.');
      return;
    }
    setError('');
    setInfo('');
    setLoading(true);
    try {
      const res = await loginInstitute({ email: email.trim(), password });
      handleOtpChallenge(res);
      setInfo(`A new 6-digit verification code was sent to ${res.emailMasked || email}.`);
    } catch (err) {
      setError(err.message || 'Failed to resend verification code.');
    } finally {
      setLoading(false);
    }
  };

  const handleBackToCredentials = () => {
    setStep('credentials');
    setOtp('');
    setPendingToken('');
    setError('');
    setInfo('');
  };

  return (
    <div className="inst-login-wrap">
      <div className="inst-login-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          <button
            type="button"
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
            className="inst-btn inst-btn-secondary"
            style={{ padding: '6px 12px', fontSize: 12 }}
          >
            <ArrowLeft size={14} />
            Back
          </button>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inst-btn inst-btn-secondary"
            style={{ padding: '6px 12px', fontSize: 12 }}
          >
            <Home size={14} />
            Home
          </button>
        </div>

        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <div className="inst-login-logo">
            <Building2 size={28} />
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#f8fafc', margin: '0 0 6px' }}>
            Institute IT Portal
          </h1>
          <p className="inst-muted" style={{ margin: 0 }}>
            {step === 'credentials'
              ? 'Dedicated sign-in for School & Institute Administrators.'
              : 'Two-step email verification required.'}
          </p>
        </div>

        {error && (
          <div role="alert" data-testid="institute-login-error" className="inst-alert inst-alert--err" style={{ marginBottom: 16 }}>
            {error}
          </div>
        )}

        {info && (
          <div data-testid="institute-login-info" className="inst-alert inst-alert--info" style={{ marginBottom: 16 }}>
            {info}
          </div>
        )}

        {step === 'credentials' ? (
          <form onSubmit={handleCredentialsSubmit} data-testid="institute-login-form" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <label htmlFor="institute-email" className="inst-label">
                Institute Email
              </label>
              <div className="inst-input-icon-wrap">
                <Mail className="inst-input-icon" />
                <input
                  id="institute-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="it-admin@school.edu"
                  className="inst-input inst-input--with-icon"
                  required
                />
              </div>
            </div>

            <div>
              <label htmlFor="institute-password" className="inst-label">
                Password
              </label>
              <div className="inst-input-icon-wrap">
                <Lock className="inst-input-icon" />
                <input
                  id="institute-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="inst-input inst-input--with-icon"
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              data-testid="institute-login-submit"
              className="inst-btn inst-btn--primary inst-btn--full"
              style={{ marginTop: 4 }}
            >
              {loading ? 'Sending Verification Code...' : 'Sign In & Send OTP'}
            </button>

            <div className="inst-divider">or</div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              data-testid="institute-google-btn"
              className="inst-btn inst-btn--secondary inst-btn--full"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Sign in with Google
            </button>
          </form>
        ) : (
          <form onSubmit={handleOtpSubmit} data-testid="institute-otp-form" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="inst-alert inst-alert--ok">
              <ShieldCheck size={16} style={{ flexShrink: 0 }} />
              <span>Enter the 6-digit code sent to {emailMasked}.</span>
            </div>

            <div>
              <label htmlFor="institute-otp" className="inst-label">
                6-Digit Verification Code
              </label>
              <input
                id="institute-otp"
                type="text"
                inputMode="numeric"
                maxLength={6}
                autoFocus
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                data-testid="institute-otp-input"
                className="inst-input inst-otp-input"
                required
              />
            </div>

            <button
              type="submit"
              disabled={loading || otp.length !== 6}
              data-testid="institute-otp-submit"
              className="inst-btn inst-btn--success inst-btn--full"
            >
              {loading ? 'Verifying Code...' : 'Verify & Open Dashboard'}
            </button>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 6 }}>
              <button
                type="button"
                onClick={handleBackToCredentials}
                data-testid="institute-otp-back"
                className="inst-btn inst-btn--secondary inst-btn--sm"
              >
                <ArrowLeft size={13} />
                Back
              </button>
              <button
                type="button"
                onClick={handleResendOtp}
                disabled={loading}
                data-testid="institute-otp-resend"
                className="inst-btn inst-btn--secondary inst-btn--sm"
                style={{ color: '#60a5fa' }}
              >
                <RefreshCw size={13} />
                Resend OTP
              </button>
            </div>
          </form>
        )}

        <div style={{ marginTop: 22, paddingTop: 18, borderTop: '1px solid #1e2d47', textAlign: 'center' }}>
          <Link to="/" style={{ fontSize: 12.5, color: '#94a3b8', textDecoration: 'none' }}>
            Return to OpenHW Studio
          </Link>
        </div>
      </div>
    </div>
  );
}
