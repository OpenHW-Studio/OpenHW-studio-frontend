import { useState, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { ArrowLeft, Home } from 'lucide-react'
import { useAuth } from '../../context/AuthContext.jsx'
// import { googleLogin } from '../../services/authService.js'

export default function AdminLoginPage() {
    const navigate = useNavigate()
    const { login, isAdminAuthenticated, adminRole } = useAuth()

    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')

    // If already logged in as admin, redirect to admin page
    useEffect(() => {
        if (isAdminAuthenticated && adminRole === 'admin') {
            navigate('/admin/dashboard')
        }
    }, [isAdminAuthenticated, adminRole, navigate])


    const handleGoogleRedirect = () => {
        localStorage.setItem("lastUsedLogin", "google");
        localStorage.setItem("authRedirectPath", "/admin/dashboard");
        const baseUrl = import.meta.env.VITE_API_BASE_URL || '/api';
        window.location.href = baseUrl.replace('/api', '') + '/auth/google?origin=' + encodeURIComponent(window.location.origin);
    }

    return (
        <div className="auth-page">
            <div className="auth-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', gap: '8px' }}>
                    <button
                        type="button"
                        onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '6px 12px', borderRadius: '8px', border: '1px solid #374151', background: 'rgba(255,255,255,0.05)', color: '#d1d5db', fontSize: '12px', cursor: 'pointer' }}
                    >
                        <ArrowLeft size={14} />
                        Back
                    </button>
                    <button
                        type="button"
                        onClick={() => navigate('/')}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '6px 12px', borderRadius: '8px', border: '1px solid #374151', background: 'rgba(255,255,255,0.05)', color: '#d1d5db', fontSize: '12px', cursor: 'pointer' }}
                    >
                        <Home size={14} />
                        Home
                    </button>
                </div>
                <div className="auth-logo">
                    <img src="/logo-Photoroom.png" alt="OpenHW-Studio" className="brand-logo brand-logo--admin" />
                </div>
                <h1 className="auth-title">Admin Login</h1>
                <p className="auth-subtitle">Restricted Area. Authorized Access Only.</p>

                {error && <div className="auth-error">⚠️ {error}</div>}

                <button
                    className={`google-btn ${loading ? 'loading' : ''}`}
                    onClick={handleGoogleRedirect}
                    disabled={loading}
                >
                    {loading ? (
                        <span className="btn-loading">Verifying...</span>
                    ) : (
                        <>
                            <svg width="20" height="20" viewBox="0 0 24 24">
                                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                            </svg>
                            Admin Google Login
                        </>
                    )}
                </button>

                <p className="auth-guest-note mt-6">
                    <Link to="/" style={{ color: '#9ca3af', textDecoration: 'none' }}>Return to main site</Link>
                </p>
            </div>

            <div className="auth-bg">
                <div className="auth-bg-circuit" />
            </div>
        </div>
    )
}
