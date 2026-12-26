import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import '../styles/TrackingPage.css';

const API_URL = (process.env.REACT_APP_API_URL || '/api').replace(/\/$/, '');

function TrackingPage() {
  const { orderId } = useParams();
  const { token } = useAuth();
  const [order, setOrder] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetch(`${API_URL}/orders/${orderId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Order not found');
        if (active) setOrder(data);
      })
      .catch((err) => { if (active) setError(err.message); });

    const events = new EventSource(`${API_URL}/orders/${orderId}/track?token=${encodeURIComponent(token)}`);
    const updateFromEvent = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (active && data.order) setOrder(data.order);
      } catch (_error) {
        if (active) setError('Received an invalid tracking update.');
      }
    };
    events.addEventListener('initial_state', updateFromEvent);
    events.addEventListener('status_change', updateFromEvent);
    events.addEventListener('delivered', updateFromEvent);
    events.onerror = () => { if (active) setError('Live tracking disconnected. The latest order status is shown when available.'); };

    return () => {
      active = false;
      events.close();
    };
  }, [orderId, token]);

  return (
    <section className="tracking-page">
      <p className="eyebrow">Order tracking</p>
      <h1>Your delivery</h1>
      <p className="tracking-id">Order ID: {orderId}</p>
      {error && <p className="tracking-message" role="status">{error}</p>}
      <div className="tracking-card" aria-live="polite">
        <span className="status-dot" />
        <div><h2>{order ? order.status.replaceAll('_', ' ') : 'Loading order…'}</h2><p>Updates arrive live while this page is open.</p></div>
      </div>
      {order?.delivery_address && <p className="tracking-address">Delivering to: {order.delivery_address}</p>}
      <Link className="tracking-back" to="/shop">Continue shopping</Link>
    </section>
  );
}

export default TrackingPage;
