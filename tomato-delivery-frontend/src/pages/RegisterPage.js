import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import '../styles/AuthPages.css';

function RegisterPage() {
  const navigate = useNavigate();
  const { register } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '' });
  const [busy, setBusy] = useState(false);
  const update = (event) => setForm({ ...form, [event.target.name]: event.target.value });

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    try {
      await register(form);
      toast.success('Account created');
      navigate('/shop', { replace: true });
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <p className="eyebrow">Tomato Delivery</p>
        <h1>Create account</h1>
        <p>Customer accounts can place and track orders.</p>
        <label>Full name<input name="name" value={form.name} onChange={update} autoComplete="name" required maxLength="255" /></label>
        <label>Email<input type="email" name="email" value={form.email} onChange={update} autoComplete="email" required maxLength="255" /></label>
        <label>Phone<input type="tel" name="phone" value={form.phone} onChange={update} autoComplete="tel" maxLength="20" /></label>
        <label>Password<input type="password" name="password" value={form.password} onChange={update} autoComplete="new-password" required minLength="12" maxLength="200" /></label>
        <small>Use at least 12 characters.</small>
        <button className="auth-button" disabled={busy}>{busy ? 'Creating account…' : 'Create customer account'}</button>
        <p className="auth-switch">Already registered? <Link to="/login">Sign in</Link></p>
      </form>
    </section>
  );
}

export default RegisterPage;
