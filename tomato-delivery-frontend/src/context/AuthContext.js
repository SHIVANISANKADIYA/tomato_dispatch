import React, { createContext, useContext, useState } from 'react';

const AuthContext = createContext(null);
const API_URL = (process.env.REACT_APP_API_URL || '/api').replace(/\/$/, '');
const SESSION_KEY = 'tomato-auth-session';

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch (_error) {
    return null;
  }
}

async function authRequest(path, data) {
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || 'Authentication request failed');
  return result;
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(readSession);

  function saveSession(next) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    setSession(next);
    return next;
  }

  async function login(email, password) {
    return saveSession(await authRequest('/auth/login', { email, password }));
  }

  async function register({ name, email, phone, password }) {
    return saveSession(await authRequest('/auth/register', { name, email, phone, password }));
  }

  function logout() {
    localStorage.removeItem(SESSION_KEY);
    setSession(null);
  }

  return (
    <AuthContext.Provider value={{ token: session?.token || null, user: session?.user || null, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used within AuthProvider');
  return value;
}
