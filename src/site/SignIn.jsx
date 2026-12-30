import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import AuthLayout, { POS_STEPS, StepList, PasswordField, TextField } from './AuthLayout.jsx';
import { enterPos, postJson } from './session.js';

function ForgotPassword({ initialEmail }) {
  const [email, setEmail] = useState(initialEmail);
  const [status, setStatus] = useState({ busy: false, message: '', error: '' });

  async function onSubmit(e) {
    e.preventDefault();
    setStatus({ busy: true, message: '', error: '' });
    try {
      const { ok, data } = await postJson('/api/auth/forgot-password', { email: email.trim() });
      setStatus(ok ? { busy: false, message: data.message, error: '' } : { busy: false, message: '', error: data.message || 'Something went wrong.' });
    } catch (_) {
      setStatus({ busy: false, message: '', error: 'Could not reach the server. Try again.' });
    }
  }

  return (
    <form className="auth-form forgot-form" onSubmit={onSubmit} noValidate>
      <p className="auth-help">Enter your account email and we'll send you a link to choose a new password.</p>
      {status.message && <div className="form-feedback-box is-success" role="status">{status.message}</div>}
      {status.error && <div className="form-feedback-box is-error" role="alert">{status.error}</div>}
      <TextField id="forgot-email" label="Account email" type="email" value={email} onChange={setEmail} autoComplete="email" placeholder="owner@store.com" />
      <button type="submit" className="btn btn-secondary btn-block" disabled={status.busy}>
        {status.busy ? 'Sending…' : 'Send reset link'}
      </button>
    </form>
  );
}

function readFilesAsAttachments(fileList) {
  const files = fileList ? Array.from(fileList).slice(0, 6) : [];
  return Promise.all(files.map(file => new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      name: file.name,
      type: file.type || 'application/octet-stream',
      size: file.size || 0,
      dataUrl: typeof reader.result === 'string' ? reader.result : ''
    });
    reader.onerror = () => resolve({ name: file.name, type: file.type, size: file.size });
    reader.readAsDataURL(file);
  })));
}

function readInitialSuspendedNotice() {
  try {
    const raw = sessionStorage.getItem('lotto_suspended_notice');
    if (!raw) return null;
    sessionStorage.removeItem('lotto_suspended_notice');
    const parsed = JSON.parse(raw);
    return parsed?.canSubmitCorrection || parsed?.code === 'STORE_SUSPENDED' ? parsed : null;
  } catch (_) {
    return null;
  }
}

// /signin is for stores only, /admin/signin for the admin only. The server checks the same (mode).
export default function SignIn({ admin = false }) {
  const location = useLocation();
  const initialNotice = React.useMemo(() => readInitialSuspendedNotice(), []);
  const notice = location.state?.notice || '';
  const [identifier, setIdentifier] = useState(location.state?.email || (!admin && localStorage.getItem('lotto_remembered_user')) || '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(initialNotice?.message || '');
  const [suspension, setSuspension] = useState(initialNotice ? { storeName: initialNotice.storeName || '', reason: initialNotice.reason || '' } : null);
  const [showResubmit, setShowResubmit] = useState(false);
  const [resubRetailerId, setResubRetailerId] = useState('');
  const [resubNotes, setResubNotes] = useState('');
  const [resubFiles, setResubFiles] = useState([]);
  const [resubStatus, setResubStatus] = useState({ busy: false, message: '', error: '' });
  const [busy, setBusy] = useState(false);
  const [showReset, setShowReset] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Enter your email or username and your password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const id = identifier.trim();
      const { ok, data } = await postJson('/api/auth/login', { identifier: id, email: id, username: id, password, mode: admin ? 'ADMIN' : 'STORE' });
      if (!ok) {
        setError(data.message || 'Incorrect email or password.');
        if (data?.code === 'STORE_SUSPENDED' || data?.canSubmitCorrection) {
          setSuspension({ storeName: data.storeName || '', reason: data.suspensionReason || '' });
        } else {
          setSuspension(null);
          setShowResubmit(false);
        }
        setBusy(false);
        return;
      }
      setSuspension(null);
      enterPos(data, id);
    } catch (_) {
      setError('Could not reach the server. Check your connection and try again.');
      setBusy(false);
    }
  }

  async function onSubmitResubmission(e) {
    e.preventDefault();
    setResubStatus({ busy: true, message: '', error: '' });
    try {
      const attachments = await readFilesAsAttachments(resubFiles);
      const { ok, data } = await postJson('/api/store/resubmit-documents', {
        identifier: identifier.trim(),
        password,
        retailerId: resubRetailerId.trim(),
        lotteryRetailerId: resubRetailerId.trim(),
        notes: resubNotes.trim(),
        licenseFiles: attachments
      });
      if (!ok) {
        setResubStatus({ busy: false, message: '', error: data.message || 'Could not submit corrected documents.' });
        return;
      }
      setResubStatus({ busy: false, message: data.message || 'Corrected documents received and queued for Admin review.', error: '' });
    } catch (_) {
      setResubStatus({ busy: false, message: '', error: 'Could not reach the server. Try again.' });
    }
  }

  return (
    <AuthLayout
      heading={admin ? 'LottoTrack Pro admin' : 'Scratch-off books, boxes and shift reports, in four simple steps.'}
      aside={admin ? null : <StepList steps={POS_STEPS} />}
    >
      <h1 className="auth-title">{admin ? 'Admin sign in' : 'Sign in'}</h1>
      <p className="auth-sub">{admin ? 'Sign in to the admin panel' : 'Sign in to LottoTrack Pro'}</p>

      {notice && <div className="form-feedback-box is-success" role="status">{notice}</div>}
      {error && <div className="form-feedback-box is-error" role="alert">{error}</div>}
      {suspension && (
        <div id="signin-suspended-box" className="form-feedback-box is-error" style={{ background: '#fffbeb', color: '#78350f', borderColor: '#f59e0b' }}>
          <div style={{ fontWeight: 700, marginBottom: '4px' }}>Account Suspended — Compliance Action Required</div>
          {suspension.reason && <div id="signin-suspended-reason" style={{ marginBottom: '8px' }}>Reason: {suspension.reason}</div>}
          <button
            type="button"
            id="signin-open-resubmit-btn"
            className="btn btn-secondary btn-block"
            onClick={() => setShowResubmit(s => !s)}
          >
            Submit Corrected Documents for Admin Review
          </button>
        </div>
      )}

      {showResubmit && (
        <form id="signin-resubmit-form" className="auth-form" onSubmit={onSubmitResubmission} noValidate style={{ marginBottom: '16px', padding: '12px', border: '1px solid #cbd5e1', borderRadius: '8px' }}>
          <p className="auth-help">Enter your account email/username and password below with updated retailer license documents.</p>
          {resubStatus.message && <div id="resub-feedback-success" className="form-feedback-box is-success" role="status">{resubStatus.message}</div>}
          {resubStatus.error && <div id="resub-feedback-error" className="form-feedback-box is-error" role="alert">{resubStatus.error}</div>}
          <TextField id="resub-retailer-id" label="Official Lottery Retailer ID" value={resubRetailerId} onChange={setResubRetailerId} placeholder="State retailer license ID" />
          <TextField id="resub-notes" label="Correction notes" value={resubNotes} onChange={setResubNotes} placeholder="Describe the updated document" />
          <div className="form-group">
            <label htmlFor="resub-files" className="form-label">Corrected documents</label>
            <input id="resub-files" type="file" className="form-input" multiple onChange={e => setResubFiles(e.target.files)} />
          </div>
          <button type="submit" id="resub-submit-btn" className="btn btn-primary btn-block" disabled={resubStatus.busy}>
            {resubStatus.busy ? 'Submitting…' : 'Send Corrected Documents'}
          </button>
        </form>
      )}

      <form className="auth-form" onSubmit={onSubmit} noValidate>
        <TextField
          id="signin-identifier"
          label="Email or username"
          value={identifier}
          onChange={setIdentifier}
          autoComplete="username"
          placeholder="name@example.com or username"
          autoFocus={!identifier}
        />
        <PasswordField
          id="signin-password"
          label="Password"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          placeholder="Enter password"
        />
        <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>

      {!admin && <>
      <button type="button" className="auth-link-btn" onClick={() => setShowReset(s => !s)} aria-expanded={showReset}>
        Forgot password?
      </button>
      {showReset && <ForgotPassword initialEmail={identifier.includes('@') ? identifier.trim() : ''} />}

      <div className="auth-divider"><span>New to LottoTrack Pro?</span></div>
      <Link to="/signup" className="btn btn-secondary btn-block">Get a license, $699 one time</Link>
      </>}
    </AuthLayout>
  );
}
