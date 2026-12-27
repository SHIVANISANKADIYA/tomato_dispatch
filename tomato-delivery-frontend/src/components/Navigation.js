import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ShoppingCart, Menu, X, LogOut, User } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import '../styles/Navigation.css';

function Navigation() {
  const [isOpen, setIsOpen] = useState(false);
  const { cart } = useCart();
  const { token, user, logout } = useAuth();
  const navigate = useNavigate();
  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <nav className="navbar">
      <div className="navbar-container">
        <Link to="/" className="navbar-logo">
          🍅 Tomato Delivery
        </Link>

        <div className={`nav-menu ${isOpen ? 'active' : ''}`}>
          <Link to="/" className="nav-link" onClick={() => setIsOpen(false)}>
            Home
          </Link>
          {user?.role !== 'rider' && user?.role !== 'admin' && <Link to="/shop" className="nav-link" onClick={() => setIsOpen(false)}>Shop</Link>}
          {user?.role === 'rider' && <Link to="/rider" className="nav-link" onClick={() => setIsOpen(false)}>Rider location</Link>}
          {user?.role === 'admin' && <Link to="/admin/riders" className="nav-link" onClick={() => setIsOpen(false)}>Register rider</Link>}
          <a href="#about" className="nav-link" onClick={() => setIsOpen(false)}>
            About
          </a>
          <a href="#contact" className="nav-link" onClick={() => setIsOpen(false)}>
            Contact
          </a>
        </div>

        <div className="nav-actions">
          <Link to="/cart" className="cart-icon">
            <ShoppingCart size={24} />
            {cartCount > 0 && <span className="cart-badge">{cartCount}</span>}
          </Link>
          {token && user ? (
            <div className="auth-links">
              <span className="logged-in-user"><User size={17} />{user.name}</span>
              <button className="logout-link" onClick={() => { logout(); navigate('/'); }}><LogOut size={17} />Log out</button>
            </div>
          ) : (
            <div className="auth-links">
              <Link to="/login" className="login-link">Sign in</Link>
              <Link to="/register" className="register-link">Sign up</Link>
            </div>
          )}
        </div>

        <button
          className="hamburger"
          onClick={() => setIsOpen(!isOpen)}
        >
          {isOpen ? <X size={24} /> : <Menu size={24} />}
        </button>
      </div>
    </nav>
  );
}

export default Navigation;
