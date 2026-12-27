import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import '../styles/AuthPages.css';

const API_URL = (process.env.REACT_APP_API_URL || '/api').replace(/\/$/, '');

function AdminRidersPage() {
  const { token } = useAuth();
  const [restaurants, setRestaurants] = useState([]);
  const [form, setForm] = useState({ name: '', email: '', phone: '', restaurant_id: '', capacity: 2 });
  const [created, setCreated] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(API_URL + '/admin/riders/restaurants', { headers: { Authorization: 'Bearer ' + token } })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error?.message || 'Could not load restaurants');
        setRestaurants(result.restaurants);
        if (result.restaurants.length) setForm((current) => ({ ...current, restaurant_id: result.restaurants[0].id }));
      })
      .catch((err) => setError(err.message));
  }, [token]);

  const update = (event) => setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setCreated(null);
    try {
      const response = await fetch(API_URL + '/admin/riders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ ...form, capacity: Number(form.capacity) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || 'Could not register rider');
      setCreated(result);
      setForm({ name: '', email: '', phone: '', restaurant_id: form.restaurant_id, capacity: 2 });
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  return (
    <section className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <p className="eyebrow">Rider accounts</p>
        <h1>Register a rider</h1>
        <p>Creates a rider login. Share the temporary password securely with the rider.</p>
        {error && <p role="alert">{error}</p>}
        {!restaurants.length && !error && <p>Add a restaurant before registering a rider.</p>}
        <label>Rider name<input name="name" value={form.name} onChange={update} maxLength="255" required /></label>
        <label>Email for sign-in<input type="email" name="email" value={form.email} onChange={update} maxLength="255" required /></label>
        <label>Phone number<input type="tel" name="phone" value={form.phone} onChange={update} maxLength="20" autoComplete="tel" required /></label>
        <label>Restaurant<select name="restaurant_id" value={form.restaurant_id} onChange={update} required>{restaurants.map((restaurant) => <option key={restaurant.id} value={restaurant.id}>{restaurant.name}</option>)}</select></label>
        <label>Rider capacity<input type="number" name="capacity" min="1" max="10" value={form.capacity} onChange={update} required /></label>
        <button className="auth-button" disabled={busy || !restaurants.length}>{busy ? 'Registering...' : 'Register rider'}</button>
        {created && <div className="rider-credentials" role="status"><h2>Rider account created</h2><p>Login email: <strong>{created.rider.email}</strong></p><p>Temporary password: <code>{created.temporary_password}</code></p><p>Show this password to the rider now. It will not be shown again.</p><p>Rider phone: {created.rider.phone}</p></div>}
      </form>
    </section>
  );
}

export default AdminRidersPage;
