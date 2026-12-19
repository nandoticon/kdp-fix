if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(registration => {
    const showUpdatePrompt = worker => {
      if (document.getElementById('sw-update-banner')) return;
      const banner = document.createElement('div');
      banner.id = 'sw-update-banner';
      banner.setAttribute('role', 'status');
      banner.style.cssText = 'position:fixed;bottom:1rem;left:50%;transform:translateX(-50%);background:#007aff;color:#fff;padding:0.75rem 1rem;border-radius:12px;display:flex;gap:0.75rem;align-items:center;z-index:9999;box-shadow:0 8px 24px rgba(0,0,0,.35)';
      const text = document.createElement('span');
      text.textContent = 'Update available';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Reload';
      button.style.cssText = 'background:#fff;color:#007aff;border:none;border-radius:8px;padding:0.4rem 0.8rem;font-weight:600;cursor:pointer';
      button.addEventListener('click', () => {
        worker.postMessage({ type: 'SKIP_WAITING' });
        setTimeout(() => window.location.reload(), 300);
      });
      banner.append(text, button);
      document.body.appendChild(banner);
    };
    if (registration.waiting) showUpdatePrompt(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          showUpdatePrompt(worker);
        }
      });
    });
    const hadControllerAtLoad = !!navigator.serviceWorker.controller;
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      // Only reload for updates on pages that already had a controller at load.
      // Never reload on the initial activation of a service worker.
      if (!hadControllerAtLoad) return;
      refreshing = true;
      window.location.reload();
    });
  }).catch(error => console.warn('Service worker registration failed:', error));
}

const fragments = [
  ['app-header', '../partials/header.html'],
  ['app-workspace', '../partials/workspace.html'],
  ['app-overview', '../partials/overview.html'],
  ['app-modals', '../partials/modals.html']
];

async function loadFragment([targetId, path]) {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) {
    throw new Error(`Unable to load ${path}: ${response.status} ${response.statusText}`);
  }
  const target = document.getElementById(targetId);
  if (!target) throw new Error(`Missing page mount point: #${targetId}`);
  target.innerHTML = await response.text();
}

try {
  await Promise.all(fragments.map(loadFragment));
  await import('./app.js');
} catch (error) {
  console.error('Application startup failed:', error);
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = `The application could not start: ${error.message}`;
  document.body.replaceChildren(message);
}
