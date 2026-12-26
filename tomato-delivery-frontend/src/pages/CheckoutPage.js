import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import '../styles/CheckoutPage.css';

const API_URL = (process.env.REACT_APP_API_URL || '/api').replace(/\/$/, '');
const DELIVERY_FEE = 2.99;

function CheckoutPage() {
  const navigate = useNavigate();
  const { cart, total, clearCart } = useCart();
  const { token, user } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({ name: user.name || '', email: user.email || '', phone: user.phone || '', address: '', city: '', zipCode: '' });
  const grandTotal = total + DELIVERY_FEE + total * 0.08;

  const update = (event) => setForm({ ...form, [event.target.name]: event.target.value });

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting || cart.length === 0) return;
    setSubmitting(true);
    try {
      const actorResponse = await fetch(`${API_URL}/eval/actors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          riders: 1,
          restaurants: 1,
          customers: 1,
        }),
      });
      const actors = await actorResponse.json();
      if (!actorResponse.ok) throw new Error(actors.error?.message || 'Could not prepare local demo actors');

      const orderResponse = await fetch(`${API_URL}/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
        },
        body: JSON.stringify({
          restaurant_id: actors.restaurants[0].id,
          items: cart.map(({ name, quantity, price }) => ({ name, quantity, price: Math.round(price * 100) })),
          delivery_address: `${form.address}, ${form.city} ${form.zipCode}`,
          lat: 40.7128,
          lng: -74.006,
          total: Math.round(grandTotal * 100),
        }),
      });
      const order = await orderResponse.json();
      if (!orderResponse.ok) throw new Error(order.error?.message || 'Order creation failed');

      clearCart();
      toast.success('Demo order created');
      navigate(`/tracking/${order.id}`);
    } catch (error) {
      toast.error(error.message || 'Could not place order');
    } finally {
      setSubmitting(false);
    }
  }

  if (cart.length === 0) return <div className="checkout-page"><h1>Your cart is empty</h1></div>;

  return (
    <div className="checkout-page">
      <h1>Checkout</h1>
      <p className="demo-note">Local demo checkout creates an order in the dispatch API. It does not charge a payment method.</p>
      <div className="checkout-container">
        <form className="checkout-form" onSubmit={handleSubmit}>
          <h2>Delivery information</h2>
          <label>Full name<input name="name" value={form.name} onChange={update} autoComplete="name" required /></label>
          <div className="form-row">
            <label>Email<input type="email" name="email" value={form.email} onChange={update} autoComplete="email" required /></label>
            <label>Phone<input type="tel" name="phone" value={form.phone} onChange={update} autoComplete="tel" required /></label>
          </div>
          <label>Street address<input name="address" value={form.address} onChange={update} autoComplete="street-address" required /></label>
          <div className="form-row">
            <label>City<input name="city" value={form.city} onChange={update} autoComplete="address-level2" required /></label>
            <label>ZIP code<input name="zipCode" value={form.zipCode} onChange={update} autoComplete="postal-code" required /></label>
          </div>
          <button className="place-order-btn" type="submit" disabled={submitting}>{submitting ? 'Creating order…' : 'Place demo order'}</button>
        </form>

        <aside className="order-summary">
          <h2>Order summary</h2>
          {cart.map((item) => <div className="summary-row" key={item.id}><span>{item.name} × {item.quantity}</span><span>${(item.price * item.quantity).toFixed(2)}</span></div>)}
          <div className="summary-row"><span>Subtotal</span><span>${total.toFixed(2)}</span></div>
          <div className="summary-row"><span>Delivery</span><span>${DELIVERY_FEE.toFixed(2)}</span></div>
          <div className="summary-row"><span>Estimated tax</span><span>${(total * 0.08).toFixed(2)}</span></div>
          <div className="summary-total"><span>Total</span><span>${grandTotal.toFixed(2)}</span></div>
        </aside>
      </div>
    </div>
  );
}

export default CheckoutPage;
