const configuredOrigin = process.env.REACT_APP_API_URL || '';
const normalizedOrigin = configuredOrigin.replace(/\/+$/, '');
export const API_URL = normalizedOrigin
  ? (normalizedOrigin.endsWith('/api') ? normalizedOrigin : normalizedOrigin + '/api')
  : '/api';
