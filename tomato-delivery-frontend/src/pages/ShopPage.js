import React, { useState } from 'react';
import ProductCard from '../components/ProductCard';
import '../styles/ShopPage.css';

function ShopPage() {
  const [selectedCategory, setSelectedCategory] = useState('all');

  const products = [
    {
      id: 1,
      name: 'Cherry Tomatoes',
      description: 'Sweet and small, perfect for salads',
      price: 3.99,
      originalPrice: 4.99,
      image: '🍅',
      badge: 'Fresh',
      rating: 5,
      reviews: 128,
      category: 'cherry'
    },
    {
      id: 2,
      name: 'Beefsteak Tomatoes',
      description: 'Large and juicy, ideal for slicing',
      price: 5.99,
      image: '🍅',
      badge: 'Popular',
      rating: 5,
      reviews: 95,
      category: 'beefsteak'
    },
    {
      id: 3,
      name: 'Roma Tomatoes',
      description: 'Perfect for sauces and cooking',
      price: 4.49,
      originalPrice: 5.49,
      image: '🍅',
      badge: 'Sale',
      rating: 4,
      reviews: 76,
      category: 'roma'
    },
    {
      id: 4,
      name: 'Heirloom Tomatoes',
      description: 'Unique flavors, premium quality',
      price: 7.99,
      image: '🍅',
      badge: 'Premium',
      rating: 5,
      reviews: 64,
      category: 'heirloom'
    },
    {
      id: 5,
      name: 'Grape Tomatoes',
      description: 'Bite-sized and sweet',
      price: 3.49,
      image: '🍅',
      badge: 'Fresh',
      rating: 4,
      reviews: 102,
      category: 'grape'
    },
    {
      id: 6,
      name: 'Plum Tomatoes',
      description: 'Meaty and low in seeds',
      price: 4.99,
      image: '🍅',
      badge: 'Fresh',
      rating: 5,
      reviews: 88,
      category: 'plum'
    },
  ];

  const filteredProducts = selectedCategory === 'all'
    ? products
    : products.filter(p => p.category === selectedCategory);

  const categories = [
    { id: 'all', name: 'All Varieties' },
    { id: 'cherry', name: 'Cherry' },
    { id: 'beefsteak', name: 'Beefsteak' },
    { id: 'roma', name: 'Roma' },
    { id: 'heirloom', name: 'Heirloom' },
    { id: 'grape', name: 'Grape' },
    { id: 'plum', name: 'Plum' },
  ];

  return (
    <div className="shop-page">
      <div className="shop-header">
        <h1>Our Tomato Selection</h1>
        <p>Choose from our variety of fresh, farm-picked tomatoes</p>
      </div>

      <div className="shop-container">
        <aside className="shop-sidebar">
          <h3>Varieties</h3>
          <div className="category-filters">
            {categories.map(cat => (
              <button
                key={cat.id}
                className={`category-btn ${selectedCategory === cat.id ? 'active' : ''}`}
                onClick={() => setSelectedCategory(cat.id)}
              >
                {cat.name}
              </button>
            ))}
          </div>
        </aside>

        <main className="shop-main">
          <div className="products-info">
            <p>Showing {filteredProducts.length} products</p>
          </div>

          <div className="products-grid">
            {filteredProducts.map(product => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>
        </main>
      </div>
    </div>
  );
}

export default ShopPage;
