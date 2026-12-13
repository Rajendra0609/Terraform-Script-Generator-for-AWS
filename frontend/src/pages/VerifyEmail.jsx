import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import API from '../api/client';
import { useAuth } from '../contexts/AuthContext';

export default function VerifyEmail() {
  const [searchParams] = useSearchParams();
  const nav = useNavigate();
  const { isAuthenticated, refreshUser } = useAuth();
  const token = searchParams.get('token') || '';
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(!token);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setPending(true);
      setError('');
      return;
    }

    let active = true;
    API.get('/api/auth/verify-email', { params: { token }, timeout: 30000 })
      .then(async () => {
        if (!active) return;
        setPending(false);
        if (isAuthenticated && refreshUser) {
          await refreshUser().catch(() => {});
        }
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setLoading(false);
        setError(err.response?.data?.error || 'The verification link is invalid or has expired.');
      });

    return () => { active = false; };
  }, [token, isAuthenticated, refreshUser]);

  const pageStyle = {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: '#F7F9FC',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    padding: 24,
  };
  const cardStyle = {
    width: 'min(440px, 100%)',
    background: '#FFFFFF',
    border: '1px solid #E5E7EB',
    borderRadius: 16,
    padding: 36,
    boxShadow: '0 12px 36px rgba(15,23,42,0.08)',
    textAlign: 'center',
  };
  const buttonStyle = {
    marginTop: 20,
    width: '100%',
    border: 'none',
    borderRadius: 10,
    padding: '12px 16px',
    background: 'linear-gradient(135deg, #00A87C 0%, #2563EB 100%)',
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: 800,
    cursor: 'pointer',
  };

  return (
    <div style={pageStyle}>
      <div style={cardStyle}>
        {pending ? (
          <>
            <div style={{ fontSize: 42, marginBottom: 16 }}>📧</div>
            <h1 style={{ margin: 0, fontSize: 22, color: '#111827' }}>Email verification required</h1>
            <p style={{ margin: '10px 0 0', color: '#6B7280', fontSize: 14 }}>
              Check your inbox for the verification link before using protected features.
            </p>
            <button type="button" style={buttonStyle} onClick={() => nav('/login')}>
              Back to Sign In
            </button>
          </>
        ) : loading ? (
          <>
            <div style={{ fontSize: 42, marginBottom: 16 }}>🔄</div>
            <h1 style={{ margin: 0, fontSize: 22, color: '#111827' }}>Verifying your email…</h1>
            <p style={{ margin: '10px 0 0', color: '#6B7280', fontSize: 14 }}>Please wait a moment.</p>
          </>
        ) : error ? (
          <>
            <div style={{ fontSize: 42, marginBottom: 16 }}>⚠️</div>
            <h1 style={{ margin: 0, fontSize: 22, color: '#991B1B' }}>Verification failed</h1>
            <p style={{ margin: '10px 0 0', color: '#6B7280', fontSize: 14 }}>{error}</p>
            <button type="button" style={buttonStyle} onClick={() => nav(isAuthenticated ? '/profile' : '/login')}>
              {isAuthenticated ? 'Open Profile' : 'Back to Sign In'}
            </button>
          </>
        ) : (
          <>
            <div style={{ fontSize: 42, marginBottom: 16 }}>✅</div>
            <h1 style={{ margin: 0, fontSize: 22, color: '#065F46' }}>Email verified</h1>
            <p style={{ margin: '10px 0 0', color: '#6B7280', fontSize: 14 }}>
              Your account is confirmed and ready to use.
            </p>
            <button type="button" style={buttonStyle} onClick={() => nav(isAuthenticated ? '/dashboard' : '/login')}>
              {isAuthenticated ? 'Open Dashboard' : 'Sign In'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
