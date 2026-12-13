import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';

export default function Profile() {
  const { user } = useAuth();
  const { c } = useTheme();
  const nav = useNavigate();
  const [resending, setResending] = useState(false);
  const [message, setMessage] = useState('');

  if (!user) return null;

  const resendVerification = async () => {
    setResending(true);
    setMessage('');
    try {
      await API.post('/api/auth/resend-verification', { email: user.email }, { timeout: 30000 });
      setMessage('If your account needs verification, a new verification request was submitted.');
    } catch (err) {
      setMessage(err.response?.data?.error || 'Could not resend the verification email.');
    } finally {
      setResending(false);
    }
  };

  const createdAt = user.created_at
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(user.created_at))
    : 'Not available';

  return (
    <div style={{ height: 'calc(100vh - 52px)', background: c.bg2, overflow: 'auto', padding: 32, boxSizing: 'border-box' }}>
      <div style={{ maxWidth: 760, margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, marginBottom: 24 }}>
          <div>
            <div style={{ color: c.accent, fontSize: 12, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Account</div>
            <h1 style={{ margin: '6px 0 0', color: c.fg, fontSize: 28 }}>Profile Dashboard</h1>
          </div>
          <button
            type="button"
            onClick={() => nav('/dashboard')}
            style={{ border: `1px solid ${c.bd}`, borderRadius: 9, background: c.inputBg, color: c.fg2, padding: '9px 14px', cursor: 'pointer', fontWeight: 700 }}
          >
            Back to Dashboard
          </button>
        </div>

        <div style={{ background: c.bg, border: `1px solid ${c.bd}`, borderRadius: 14, padding: 24, boxShadow: '0 4px 14px rgba(15,23,42,0.05)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16 }}>
            <ProfileField label="Email" value={user.email} />
            <ProfileField label="Role" value={(user.role || 'user').toUpperCase()} />
            <ProfileField label="Email status" value={user.email_verified ? 'VERIFIED' : 'NOT VERIFIED'} />
            <ProfileField label="Account created" value={createdAt} />
          </div>

          {!user.email_verified && (
            <div style={{ marginTop: 20, border: '1px solid #FDE68A', background: c.warnBg, borderRadius: 10, padding: 14 }}>
              <div style={{ color: c.warn, fontWeight: 800, fontSize: 13 }}>Email verification required</div>
              <div style={{ color: c.fg2, fontSize: 13, marginTop: 4 }}>Check your inbox for the verification link.</div>
              <button
                type="button"
                onClick={resendVerification}
                disabled={resending}
                style={{ marginTop: 12, border: 'none', borderRadius: 8, background: c.accent, color: '#FFFFFF', padding: '9px 12px', cursor: resending ? 'not-allowed' : 'pointer', opacity: resending ? 0.65 : 1, fontWeight: 700 }}
              >
                {resending ? 'Sending…' : 'Resend verification email'}
              </button>
            </div>
          )}

          {message && (
            <div role="status" style={{ marginTop: 14, color: c.fg2, fontSize: 13 }}>{message}</div>
          )}
        </div>
      </div>
    </div>
  );
}

function ProfileField({ label, value }) {
  const { c } = useTheme();
  return (
    <div style={{ border: `1px solid ${c.bd}`, borderRadius: 10, padding: 16, background: c.bg2 }}>
      <div style={{ color: c.fg3, fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</div>
      <div style={{ color: c.fg, fontSize: 14, fontWeight: 700, marginTop: 7, wordBreak: 'break-word' }}>{value}</div>
    </div>
  );
}
