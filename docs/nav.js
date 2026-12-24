// Menu du bas, commun aux pages de l'app (inspiré de la barre d'onglets de la maquette).
// Chaque page l'inclut avec <script src="./nav.js"></script> : l'onglet de la page courante est mis en avant.
(() => {
  const TABS = [
    { href: './', page: '', label: 'Accueil', icon: './icons/flower.png' },
    { href: './planning', page: 'planning', label: 'Shifts', path: 'M3 6H21V21H3ZM7 3V8M17 3V8M3 11H21' },
    { href: './evenements', page: 'evenements', label: 'Évènements', path: 'M12 2L15 9L22 10L17 15L18 22L12 18L6 22L7 15L2 10L9 9Z' },
    { href: './scanner', page: 'scanner', label: 'Scanner', path: 'M3 8V3H8M16 3H21V8M21 16V21H16M8 21H3V16M7 12H17' },
    { href: './equipes', page: 'equipes', label: 'Équipes', path: 'M3 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M10 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M17 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M5 8.5V15M5 15L3 21M5 15L7 21M12 8.5V15M12 15L10 21M12 15L14 21M19 8.5V15M19 15L17 21M19 15L21 21M2 13L5 9.5L8.5 13L12 9.5L15.5 13L19 9.5L22 13' },
  ];
  // /planning, /planning.html ou /planning?… → « planning »
  // L'accueil est servi sur / ou /index.html : les deux donnent « ».
  const current = location.pathname.split('/').pop().replace(/\.html$/, '').replace(/^index$/, '');
  const petals = '<svg class="petals" aria-hidden="true" viewBox="0 0 180 180" preserveAspectRatio="none"><path d="M37 0H128C95 22 71 42 17 61C2 66 -4 57 4 41C12 22 14 12 37 0M141 0H180V5C147 34 132 64 102 89C72 112 69 84 32 91C13 94 18 82 32 72C62 51 98 30 141 0M180 15V112C169 129 154 131 133 138C112 146 100 174 84 177C65 183 69 158 78 134C93 93 142 47 180 15M180 125V180H158Q152 163 180 125"/></svg>';
  const nav = document.createElement('nav');
  nav.className = 'tabbar';
  nav.setAttribute('aria-label', 'Menu principal');
  nav.innerHTML = petals + TABS.map(t => {
    const on = t.page === current;
    return `<a href="${t.href}" data-tab="${t.page}"${on ? ' class="active" aria-current="page"' : ''}>
      ${t.icon
        ? `<img src="${t.icon}" alt="" aria-hidden="true">`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${t.path}"/></svg>`}${t.label}</a>`;
  }).join('');
  document.body.appendChild(nav);
  document.body.classList.add('has-tabbar');
})();
