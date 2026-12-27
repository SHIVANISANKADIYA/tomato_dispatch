import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import '../styles/TrackingPage.css';

const API_URL = (process.env.REACT_APP_API_URL || '/api').replace(/\/$/, '');

function RiderLocationPage() {
  const { token, user } = useAuth();
  const [sharing, setSharing] = useState(false);
  const [location, setLocation] = useState(null);
  const [message, setMessage] = useState('');
  const watchId = useRef(null);
  const lastSent = useRef(0);

  useEffect(() => () => {
    if (watchId.current !== null) navigator.geolocation?.clearWatch(watchId.current);
  }, []);

  function stopSharing() {
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
    setSharing(false);
  }

  function startSharing() {
    if (!navigator.geolocation) { setMessage('This device does not support location sharing.'); return; }
    setMessage('Waiting for GPS permission and location...');
    watchId.current = navigator.geolocation.watchPosition(async (position) => {
      const now = Date.now();
      setLocation({ lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy, time: new Date(now) });
      if (now - lastSent.current < 5000) return;
      lastSent.current = now;
      try {
        const response = await fetch(API_URL + '/riders/' + user.actor_id + '/location', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error?.message || 'Location update failed');
        setMessage('Location shared at ' + new Date().toLocaleTimeString());
      } catch (error) { setMessage(error.message); }
    }, (error) => setMessage(error.message || 'Could not read device location.'), { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    setSharing(true);
  }

  return (
    <section className="tracking-page">
      <p className="eyebrow">Rider mode</p>
      <h1>Share your delivery location</h1>
      <p>Signed in as {user.name} ({user.phone}). Keep this page open during deliveries and allow location access.</p>
      <div className="tracking-card"><span className="status-dot" /><div><h2>{sharing ? 'Location sharing is on' : 'Location sharing is off'}</h2><p>{message || 'Your location is sent securely to active order tracking.'}</p></div></div>
      {location && <section className="tracking-detail-card"><h2>Last device location</h2><p>Latitude {location.lat.toFixed(5)}, longitude {location.lng.toFixed(5)}</p><p>GPS accuracy about {Math.round(location.accuracy)} meters</p></section>}
      {!sharing ? <button className="cancel-order-btn" type="button" onClick={startSharing}>Start sharing location</button> : <button className="cancel-order-btn" type="button" onClick={stopSharing}>Stop sharing location</button>}
      <p className="tracking-message">Location access requires HTTPS, except on localhost. Keep the browser page open; background browser limits can pause GPS updates.</p>
    </section>
  );
}

export default RiderLocationPage;
