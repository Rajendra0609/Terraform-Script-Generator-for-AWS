import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../api/client';
import { useAuth } from '../contexts/AuthContext';

export default function ChangePassword() {
  const nav = useNavigate();
  const { user, loading, isAuthenticated, loginWithToken } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (loading) return;
    if (!isAuthenticated) {
      nav('/login', { replace: true });
      return;
    }
    if (user && !user.must_change_password) {
      nav('/dashboard', { replace: true });
    }
  }, [loading, isAuthenticated, user, nav]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (newPassword === currentPassword) {
      setError('New password must be different from the current password.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await API.post(
        '/api/auth/change-password',
        { currentPassword, newPassword },
        { timeout: 30000 }
      );
      if (response.data?.token && loginWithToken) {
        await loginWithToken(response.data.token);
      }
      nav('/dashboard', { replace: true });
    } catch (err) {
      setError(err.response?.data?.error || 'Could not change your password.');
    } finally {
      setSubmitting(false);
    }
  };

  const inputStyle = {
    width: '100%',
    boxSizing: 'border-box',
    border: '1px solid #D1D9E6',
    borderRadius: 10,
    padding: '12px 14px',
    color: '#1A2340',
    fontSize: 14,
  };

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'linear-gradient(135deg, #0F172A 0%, #1E293B 50%, #0F172A 100%)',
      padding: 24,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    }}>
      <div style={{
        width: 'min(440px, 100%)',
        background: '#FFFFFF',
        borderRadius: 20,
        padding: '36px',
        boxShadow: '0 20px 60px rgba(0,0,0,0.30)',
      }}>
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <div style={{ fontSize: 42, marginBottom: 12 }}>🔐</div>
          <h1 style={{ margin: 0, color: '#111827', fontSize: 22 }}>Change your password</h1>
          <p style={{ margin: '8px 0 0', color: '#6B7280', fontSize: 14, lineHeight: 1.6 }}>
            {user?.email
              ? `First sign-in security step for ${user.email}.`
              : 'This account requires an immediate password change.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <label style={{ color: '#374151', fontSize: 13, fontWeight: 700 }}>
            Current password
            <input
              type={showPasswords ? 'text' : 'password'}
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              autoComplete="current-password"
              disabled={submitting}
              style={{ ...inputStyle, marginTop: 6 }}
              required
            />
          </label>

          <label style={{ color: '#374151', fontSize: 13, fontWeight: 700 }}>
            New password
            <input
              type={showPasswords ? 'text' : 'password'}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              autoComplete="new-password"
              disabled={submitting}
              style={{ ...inputStyle, marginTop: 6 }}
              required
            />
          </label>

          <label style={{ color: '#374151', fontSize: 13, fontWeight: 700 }}>
            Confirm new password
            <input
              type={showPasswords ? 'text' : 'password'}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              autoComplete="new-password"
              disabled={submitting}
              style={{ ...inputStyle, marginTop: 6 }}
              required
            />
          </label>

          <label style={{ color: '#6B7280', fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              checked={showPasswords}
              onChange={(event) => setShowPasswords(event.target.checked)}
              disabled={submitting}
            />
            Show passwords
          </label>

          {error && (
            <div role="alert" style={{
              border: '1px solid #FECACA',
              background: '#FEF2F2',
              color: '#B91C1C',
              borderRadius: 10,
              padding: '10px 12px',
              fontSize: 13,
            }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !currentPassword || !newPassword || !confirmPassword}
            style={{
              border: 'none',
              borderRadius: 10,
              padding: '13px',
              background: submitting ? '#9CA3AF' : 'linear-gradient(135deg, #00A87C 0%, #2563EB 100%)',
              color: '#FFFFFF',
              fontSize: 14,
              fontWeight: 800,
              cursor: submitting ? 'not-allowed' : 'pointer',
            }}
          >
            {submitting ? 'Updating password…' : 'Update password'}
          </button>
        </form>
      </div>
    </div>
  );
}
