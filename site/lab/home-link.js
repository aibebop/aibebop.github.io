// The way back from a simulation: the wordmark on the left edge of the window, set like the title on the spine of a book.
// Over the numbers of a self-check (?check=1) it lies flat in the lower corner. Pictures of a simulation (?embed) are taken
// without it.
(() => {
  if (/[?&]embed\b/.test(location.search)) return;
  const style = document.createElement('style');
  style.textContent = `
    .home-link { position: fixed; left: 0; top: 34%; z-index: 60; display: grid; place-content: center; width: 44px; height: 112px; border-radius: 0 6px 6px 0; background: rgb(0 0 0 / 0.35); color: #fff; opacity: 0.75; transition: opacity 180ms linear; }
    .home-link:hover, .home-link:focus-visible { opacity: 1; }
    .home-link:focus-visible { outline: 2px solid currentColor; outline-offset: -4px; }
    .home-link img { flex: none; width: 80px; height: auto; transform: rotate(-90deg); }
    .home-link.flat { top: auto; bottom: 0; width: 112px; height: 48px; border-radius: 0 6px 0 0; background: rgb(0 0 0 / 0.8); }
    .home-link.flat img { transform: none; }`;
  const link = document.createElement('a');
  link.className = /[?&]check\b/.test(location.search) ? 'home-link flat' : 'home-link';
  link.href = '../../';
  link.setAttribute('aria-label', 'aibebop, home');
  link.innerHTML = '<img src="../wordmark.svg" alt="">';
  document.head.append(style);
  document.body.append(link);
})();
