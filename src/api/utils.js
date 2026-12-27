const { validate: isUuid } = require('uuid');

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function validCoordinates(lat, lng) {
  return Number.isFinite(Number(lat)) && Number(lat) >= -90 && Number(lat) <= 90 &&
    Number.isFinite(Number(lng)) && Number(lng) >= -180 && Number(lng) <= 180;
}

const DB_TO_API_STATUS = {
  pending: 'PLACED',
  assigned: 'ACCEPTED',
  ready: 'READY',
  picked_up: 'PICKED_UP',
  delivered: 'DELIVERED',
  cancelled: 'CANCELLED',
};

function apiStatus(status) {
  return DB_TO_API_STATUS[status] || status;
}

function orderFromRow(row) {
  return {
    id: row.id,
    customer_id: row.customer_id,
    restaurant_id: row.restaurant_id,
    items: row.items,
    delivery_address: row.delivery_address,
    lat: Number(row.lat),
    lng: Number(row.lng),
    status: apiStatus(row.status),
    rider_id: row.rider_id,
    eta: row.eta,
    total: Number(row.total),
    payment_status: row.payment_status,
    created_at: row.created_at,
    assigned_at: row.assigned_at,
    delivered_at: row.delivered_at,
  };
}

function isValidUuid(value) {
  return typeof value === 'string' && isUuid(value);
}

module.exports = { asyncRoute, validCoordinates, orderFromRow, apiStatus, isValidUuid };
