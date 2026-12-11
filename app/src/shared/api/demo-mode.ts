// A separate document owns the demo transport for its entire lifetime.
const preview = new URLSearchParams(window.location.search).get('tour-preview');
export const demoMode = preview === 'welcome' || preview === 'planning' ? preview : null;
