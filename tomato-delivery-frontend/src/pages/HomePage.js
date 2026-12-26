import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Truck, Leaf, Clock } from 'lucide-react';
import '../styles/HomePage.css';

function HomePage() {
  return (
    <div className="home-page">
      {/* Hero Section */}
      <section className="hero">
        <div className="hero-content">
          <h1>Fresh Tomatoes Delivered Fast</h1>
          <p>Get farm-fresh tomatoes delivered to your doorstep in minutes. Quality guaranteed!</p>
          <Link to="/shop" className="cta-button">
            Shop Now <ArrowRight size={20} />
          </Link>
        </div>
        <div className="hero-image">
          <div className="tomato-illustration">🍅</div>
        </div>
      </section>

      {/* Features Section */}
      <section className="features">
        <h2>Why Choose Us?</h2>
        <div className="features-grid">
          <div className="feature-card">
            <div className="feature-icon">
              <Truck size={32} />
            </div>
            <h3>Fast Delivery</h3>
            <p>Get your tomatoes in 30 minutes or less</p>
          </div>

          <div className="feature-card">
            <div className="feature-icon">
              <Leaf size={32} />
            </div>
            <h3>Farm Fresh</h3>
            <p>Picked fresh from local farms daily</p>
          </div>

          <div className="feature-card">
            <div className="feature-icon">
              <Clock size={32} />
            </div>
            <h3>24/7 Service</h3>
            <p>Order anytime, we deliver round the clock</p>
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="cta-section">
        <h2>Ready to Order?</h2>
        <p>Browse our selection of fresh tomatoes and place your order today</p>
        <Link to="/shop" className="cta-button-large">
          Start Shopping
        </Link>
      </section>
    </div>
  );
}

export default HomePage;
