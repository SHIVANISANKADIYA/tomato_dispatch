import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import '../styles/TrackingPage.css';

const API_URL = (process.env.REACT_APP_API_URL || '/api').replace(/\/$/, '');

function TrackingPage() {
  const { orderId } = useParams();
  const { token } = useAuth();
  const [order, setOrder] = useState(null);
  const [riderLocation, setRiderLocation] = useState(null);
  const [eta, setEta] = useState(null);
  const [error, setError] = useState('');
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    let active = true;
    fetch(API_URL + '/orders/' + orderId, { headers: { Authorization: 'Bearer ' + token } })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error?.message || 'Order not found');
        if (active) {
          setOrder(data);
          setEta(data.eta || null);
        }
      })
      .catch((err) => { if (active) setError(err.message); });

    const events = new EventSource(API_URL + '/orders/' + orderId + '/track?token=' + encodeURIComponent(token));
    const updateFromEvent = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (!active) return;
        if (data.order) {
          setOrder(data.order);
          setEta(data.order.eta || data.eta || null);
        }
        if (Object.prototype.hasOwnProperty.call(data, 'rider_location')) setRiderLocation(data.rider_location);
        if (event.type === 'location_update' || data.type === 'location_update') {
          setRiderLocation({ lat: data.lat, lng: data.lng, reported_at: data.timestamp || new Date().toISOString() });
        }
        if (data.eta) setEta(data.eta);
        setError('');
      } catch (_error) {
        if (active) setError('Received an invalid tracking update.');
      }
    };
    ['initial_state', 'status_change', 'delivered', 'assigned', 'location_update', 'payment_confirmed'].forEach((name) => {
      events.addEventListener(name, updateFromEvent);
    });
    events.onerror = () => { if (active) setError('Live tracking disconnected. Reconnectingâ€¦'); };

    return () => {
      active = false;
      events.close();
    };
  }, [orderId, token]);

  useEffect(() => {
    let workflow;
    try { workflow = JSON.parse(sessionStorage.getItem('demo-workflow:' + orderId) || 'null'); }
    catch (_error) { workflow = null; }
    if (!workflow?.riderToken || !workflow?.riderId) return undefined;

    let active = true;
    let busy = false;
    let assigned = false;
    let lastPing = 0;
    let step = 0;
    const ping = async () => {
      const lat = Number(workflow.lat) + Math.sin(step / 4) * 0.00045;
      const lng = Number(workflow.lng) + Math.cos(step / 4) * 0.00045;
      const response = await fetch(API_URL + '/riders/' + workflow.riderId + '/location', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + workflow.riderToken },
        body: JSON.stringify({ lat, lng, accuracy: 8 }),
      });
      if (response.ok) {
        step += 1;
        lastPing = Date.now();
      }
    };
    const tick = async () => {
      if (!active || busy) return;
      busy = true;
      try {
        if (Date.now() - lastPing >= 5000) await ping();
        if (!assigned) {
          const response = await fetch(API_URL + '/riders/' + workflow.riderId + '/offers', {
            headers: { Authorization: 'Bearer ' + workflow.riderToken },
          });
          if (response.ok) {
            const result = await response.json();
            const offer = result.offers.find((item) => item.order_id === orderId);
            if (offer) {
              const accepted = await fetch(API_URL + '/riders/' + workflow.riderId + '/offers/' + offer.offer_id + '/accept', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + workflow.riderToken },
                body: '{}',
              });
              assigned = accepted.ok;
              if (assigned) {
                lastPing = 0;
                await ping();
              }
            }
          }
        } else if (Date.now() - lastPing >= 2000) {
          await ping();
        }
      } catch (_error) {
        // SSE remains the source of displayed status/location; the demo rider retries on the next tick.
      } finally {
        busy = false;
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [orderId]);

  const canCancel = order && ['PLACED', 'ACCEPTED', 'READY'].includes(order.status);
  const cancelOrder = async () => {
    if (!canCancel || cancelling || !window.confirm('Cancel this order?')) return;
    setCancelling(true);
    try {
      const response = await fetch(API_URL + '/orders/' + orderId + '/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ status: 'CANCELLED' }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || 'Could not cancel order');
      setOrder(result);
      setRiderLocation(null);
      setEta(null);
      setError('');
    } catch (err) { setError(err.message); }
    finally { setCancelling(false); }
  };

  const etaText = eta ? new Date(eta).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'Waiting for rider location';
  const statusText = order ? order.status.replaceAll('_', ' ').toLowerCase() : 'Loading orderâ€¦';

  return (
    <section className="tracking-page">
      <p className="eyebrow">Order tracking</p>
      <h1>Your delivery</h1>
      <p className="tracking-id">Order ID: {orderId}</p>
      {error && <p className="tracking-message" role="status">{error}</p>}
      <div className="tracking-card" aria-live="polite">
        <span className="status-dot" />
        <div><h2>{statusText}</h2><p>Order status updates arrive live.</p></div>
      </div>
      <div className="tracking-details" aria-live="polite">
        <section className="tracking-detail-card">
          <h2>Estimated arrival</h2>
          <p>{etaText}</p>
          {riderLocation?.reported_at && <small>Updated {new Date(riderLocation.reported_at).toLocaleTimeString()}</small>}
        </section>
        <section className="tracking-detail-card">
          <h2>Rider location</h2>
          {riderLocation?.lat !== undefined && riderLocation?.lng !== undefined ? (
            <>
              <p>Latitude {Number(riderLocation.lat).toFixed(5)}, longitude {Number(riderLocation.lng).toFixed(5)}</p>
              <a href={'https://maps.google.com/?q=' + riderLocation.lat + ',' + riderLocation.lng} target="_blank" rel="noreferrer">View rider on map</a>
            </>
          ) : <p>{order?.rider_id ? 'Waiting for the riderâ€™s next location pingâ€¦' : 'A rider will appear here after accepting the delivery.'}</p>}
        </section>
      </div>
      {order?.status === 'CANCELLED' && <p className="tracking-message" role="status">This order was cancelled.</p>}
      {canCancel && <button className="cancel-order-btn" type="button" onClick={cancelOrder} disabled={cancelling}>{cancelling ? 'Cancelling...' : 'Cancel order'}</button>}
      {order?.delivery_address && <p className="tracking-address">Delivering to: {order.delivery_address}</p>}
      <Link className="tracking-back" to="/shop">Continue shopping</Link>
    </section>
  );
}

export default TrackingPage;
