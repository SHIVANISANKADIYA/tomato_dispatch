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
  const [pendingWorkflow, setPendingWorkflow] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('checkout-pending-workflow') || 'null'); }
    catch (_error) { return null; }
  });
  const pendingOrderId = pendingWorkflow?.orderId || null;
  const [idempotencyKey] = useState(() => window.crypto?.randomUUID?.() || String(Date.now()) + '-' + Math.random());
  const [form, setForm] = useState({ name: user.name || '', email: user.email || '', phone: user.phone || '', address: '', city: '', zipCode: '' });
  const grandTotal = total + DELIVERY_FEE + total * 0.08;

  const update = (event) => setForm({ ...form, [event.target.name]: event.target.value });

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting || (cart.length === 0 && !pendingOrderId)) return;
    setSubmitting(true);
    try {
      let workflow = pendingWorkflow;
      let orderId = workflow?.orderId;
      if (!orderId) {
        const actorResponse = await fetch(API_URL + '/eval/actors', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ riders: 1, restaurants: 1, customers: 1, near: { lat: 40.7128, lng: -74.006 } }),
        });
        const actors = await actorResponse.json();
        if (!actorResponse.ok) throw new Error(actors.error?.message || 'Could not prepare local demo actors');

        const demoRider = actors.riders[0];
        const restaurant = actors.restaurants[0];
        const pingResponse = await fetch(API_URL + '/riders/' + demoRider.id + '/location', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + demoRider.token },
          body: JSON.stringify({ lat: 40.7128, lng: -74.006 }),
        });
        if (!pingResponse.ok) throw new Error('Could not start the local demo rider');

        const orderResponse = await fetch(API_URL + '/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + token,
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            restaurant_id: restaurant.id,
            items: cart.map(({ name, quantity, price }) => ({ name, quantity, price: Math.round(price * 100) })),
            delivery_address: form.address + ', ' + form.city + ' ' + form.zipCode,
            lat: 40.7128,
            lng: -74.006,
            total: Math.round(grandTotal * 100),
          }),
        });
        const order = await orderResponse.json();
        if (!orderResponse.ok) throw new Error(order.error?.message || 'Order creation failed');
        orderId = order.id;
        workflow = {
          orderId,
          restaurantToken: restaurant.token,
          riderId: demoRider.id,
          riderToken: demoRider.token,
          lat: 40.7128,
          lng: -74.006,
        };
        setPendingWorkflow(workflow);
        sessionStorage.setItem('checkout-pending-workflow', JSON.stringify(workflow));
        sessionStorage.setItem('demo-workflow:' + orderId, JSON.stringify(workflow));
      }

      const paymentResponse = await fetch(API_URL + '/payments/mock/charge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ order_id: orderId }),
      });
      const payment = await paymentResponse.json();
      if (!paymentResponse.ok) throw new Error(payment.error?.message || 'Mock payment failed. You can retry it.');

      const currentResponse = await fetch(API_URL + '/orders/' + orderId, {
        headers: { Authorization: 'Bearer ' + token },
      });
      const currentOrder = await currentResponse.json();
      if (!currentResponse.ok) throw new Error(currentOrder.error?.message || 'Could not load paid order');
      if (currentOrder.status === 'PLACED') {
        const accepted = await fetch(API_URL + '/orders/' + orderId + '/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + workflow.restaurantToken },
          body: JSON.stringify({ status: 'ACCEPTED' }),
        });
        if (!accepted.ok) throw new Error('Payment succeeded, but restaurant acceptance failed. Retry checkout.');
      }
      if (currentOrder.status === 'PLACED' || currentOrder.status === 'ACCEPTED') {
        const ready = await fetch(API_URL + '/orders/' + orderId + '/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + workflow.restaurantToken },
          body: JSON.stringify({ status: 'READY' }),
        });
        if (!ready.ok) throw new Error('Payment succeeded, but dispatch could not start. Retry checkout.');
      }

      sessionStorage.removeItem('checkout-pending-workflow');
      clearCart();
      toast.success('Mock payment approved');
      navigate('/tracking/' + orderId);
    } catch (error) {
      toast.error(error.message || 'Could not complete checkout');
    } finally {
      setSubmitting(false);
    }
  }

  if (cart.length === 0 && !pendingOrderId) return <div className="checkout-page"><h1>Your cart is empty</h1></div>;

  return (
    <div className="checkout-page">
      <h1>Checkout</h1>
      <p className="demo-note">Demo payment is enabled. No real card details or money are used. A local demo rider will send location pings while the tracking page is open.</p>
      <div className="checkout-container">
        <form className="checkout-form" onSubmit={handleSubmit}>
          <h2>Delivery information</h2>
          <label>Full name<input name="name" value={form.name} onChange={update} autoComplete="name" required disabled={!!pendingOrderId} /></label>
          <div className="form-row">
            <label>Email<input type="email" name="email" value={form.email} onChange={update} autoComplete="email" required disabled={!!pendingOrderId} /></label>
            <label>Phone<input type="tel" name="phone" value={form.phone} onChange={update} autoComplete="tel" required disabled={!!pendingOrderId} /></label>
          </div>
          <label>Street address<input name="address" value={form.address} onChange={update} autoComplete="street-address" required disabled={!!pendingOrderId} /></label>
          <div className="form-row">
            <label>City<input name="city" value={form.city} onChange={update} autoComplete="address-level2" required disabled={!!pendingOrderId} /></label>
            <label>ZIP code<input name="zipCode" value={form.zipCode} onChange={update} autoComplete="postal-code" required disabled={!!pendingOrderId} /></label>
          </div>
          {pendingOrderId && <p className="payment-retry-note">Order created. Retry the mock payment to continue tracking.</p>}
          <button className="place-order-btn" type="submit" disabled={submitting}>
            {submitting ? 'Processing payment…' : 'Pay $' + grandTotal.toFixed(2) + ' with mock provider'}
          </button>
        </form>

        <aside className="order-summary">
          <h2>Order summary</h2>
          {cart.map((item) => <div className="summary-row" key={item.id}><span>{item.name} × {item.quantity}</span><span>{'$' + (item.price * item.quantity).toFixed(2)}</span></div>)}
          <div className="summary-row"><span>Subtotal</span><span>{'$' + total.toFixed(2)}</span></div>
          <div className="summary-row"><span>Delivery</span><span>{'$' + DELIVERY_FEE.toFixed(2)}</span></div>
          <div className="summary-row"><span>Estimated tax</span><span>{'$' + (total * 0.08).toFixed(2)}</span></div>
          <div className="summary-total"><span>Total</span><span>{'$' + grandTotal.toFixed(2)}</span></div>
        </aside>
      </div>
    </div>
  );
}

export default CheckoutPage;
