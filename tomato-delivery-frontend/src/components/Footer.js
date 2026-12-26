import React from 'react';
import { Facebook, Twitter, Instagram, Mail, Phone, MapPin } from 'lucide-react';
import '../styles/Footer.css';

function Footer() {
  return (
    <footer className="footer">
      <div className="footer-content">
        <div className="footer-section">
          <h3>🍅 Tomato Delivery</h3>
          <p>Fresh tomatoes delivered to your doorstep in minutes.</p>
          <div className="social-icons">
            <a href="#facebook" aria-label="Facebook"><Facebook size={20} /></a>
            <a href="#twitter" aria-label="Twitter"><Twitter size={20} /></a>
            <a href="#instagram" aria-label="Instagram"><Instagram size={20} /></a>
          </div>
        </div>

        <div className="footer-section">
          <h4>Quick Links</h4>
          <ul>
            <li><a href="/">Home</a></li>
            <li><a href="/shop">Shop</a></li>
            <li><a href="#about">About Us</a></li>
            <li><a href="#contact">Contact</a></li>
          </ul>
        </div>

        <div className="footer-section">
          <h4>Contact Info</h4>
          <div className="contact-item">
            <Phone size={18} />
            <span>+1 (555) 123-4567</span>
          </div>
          <div className="contact-item">
            <Mail size={18} />
            <span>info@tomatodelivery.com</span>
          </div>
          <div className="contact-item">
            <MapPin size={18} />
            <span>123 Fresh Street, Garden City</span>
          </div>
        </div>

        <div className="footer-section">
          <h4>Newsletter</h4>
          <div className="newsletter">
            <input type="email" placeholder="Your email" />
            <button>Subscribe</button>
          </div>
        </div>
      </div>

      <div className="footer-bottom">
        <p>&copy; 2024 Tomato Delivery. All rights reserved.</p>
      </div>
    </footer>
  );
}

export default Footer;
