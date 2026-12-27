import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Building2, Mail, Lock, ShieldCheck, ArrowLeft, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  loginInstitute,
  googleLoginInstitute,
  verifyInstituteOtp,
} from '../../services/instituteService.js';

export default function InstituteLoginPage({ onGoogleCredential } = {}) {
  const navigate = useNavigate();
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
    <div className="min-h-screen bg-[#070b14] text-slate-100 flex items-center justify-center p-6 relative overflow-hidden">
      <div className="absolute top-[-15%] left-[-10%] w-[45%] h-[45%] bg-blue-600/10 blur-[140px] rounded-full pointer-events-none" />
      <div className="absolute bottom-[-15%] right-[-10%] w-[45%] h-[45%] bg-cyan-500/10 blur-[140px] rounded-full pointer-events-none" />

      <div className="relative z-10 w-full max-w-md bg-slate-900/90 border border-slate-800 rounded-2xl shadow-2xl p-8 backdrop-blur-md">
        <div className="flex flex-col items-center text-center mb-7">
          <div className="w-14 h-14 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center mb-4">
            <Building2 className="w-7 h-7 text-blue-400" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Institute IT Portal
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {step === 'credentials'
              ? 'Dedicated sign-in for School & Institute Administrators.'
              : 'Two-step email verification required.'}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            data-testid="institute-login-error"
            className="mb-4 px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-sm"
          >
            {error}
          </div>
        )}

        {info && (
          <div
            data-testid="institute-login-info"
            className="mb-4 px-4 py-3 rounded-lg bg-blue-500/10 border border-blue-500/30 text-blue-200 text-sm"
          >
            {info}
          </div>
        )}

        {step === 'credentials' ? (
          <form onSubmit={handleCredentialsSubmit} className="space-y-4" data-testid="institute-login-form">
            <div>
              <label htmlFor="institute-email" className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                Institute Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="institute-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="it-admin@school.edu"
                  className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-slate-950/70 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500"
                  required
                />
              </div>
            </div>

            <div>
              <label htmlFor="institute-password" className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="institute-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-slate-950/70 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500"
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              data-testid="institute-login-submit"
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-semibold text-sm transition-colors cursor-pointer"
            >
              {loading ? 'Sending Verification Code...' : 'Sign In & Send OTP'}
            </button>

            <div className="flex items-center gap-3 my-4">
              <div className="h-px flex-1 bg-slate-800" />
              <span className="text-xs text-slate-500 uppercase tracking-wider">or</span>
              <div className="h-px flex-1 bg-slate-800" />
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              data-testid="institute-google-btn"
              className="w-full py-2.5 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-medium text-sm flex items-center justify-center gap-2.5 transition-colors cursor-pointer disabled:opacity-60"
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
          <form onSubmit={handleOtpSubmit} className="space-y-4" data-testid="institute-otp-form">
            <div className="flex items-center gap-2 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Enter the 6-digit code sent to {emailMasked}.</span>
            </div>

            <div>
              <label htmlFor="institute-otp" className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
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
                className="w-full px-4 py-3 text-center tracking-[0.5em] font-mono text-xl rounded-lg bg-slate-950/70 border border-slate-700 text-white placeholder-slate-600 focus:outline-none focus:border-blue-500"
                required
              />
            </div>

            <button
              type="submit"
              disabled={loading || otp.length !== 6}
              data-testid="institute-otp-submit"
              className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-semibold text-sm transition-colors cursor-pointer"
            >
              {loading ? 'Verifying Code...' : 'Verify & Open Dashboard'}
            </button>

            <div className="flex items-center justify-between pt-2 text-xs">
              <button
                type="button"
                onClick={handleBackToCredentials}
                data-testid="institute-otp-back"
                className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back
              </button>
              <button
                type="button"
                onClick={handleResendOtp}
                disabled={loading}
                data-testid="institute-otp-resend"
                className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Resend OTP
              </button>
            </div>
          </form>
        )}

        <div className="mt-6 pt-5 border-t border-slate-800 text-center">
          <Link to="/" className="text-xs text-slate-500 hover:text-slate-300 transition-colors">
            Return to OpenHW Studio
          </Link>
        </div>
      </div>
    </div>
  );
}
