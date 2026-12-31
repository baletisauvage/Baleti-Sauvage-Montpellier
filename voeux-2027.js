/* Vœux temporaires du 1er au 7 janvier 2027, heure de Montpellier (CET). */
(() => {
  'use strict';
  const start = 1798758000000, end = 1799362800000;
  const key = 'baleti-voeux-2027-v1';
  const opened = () => document.querySelector('#menuScreen.open,.modal.open,#photoLightbox.open');
  const seen = () => {
    try { if (localStorage.getItem(key)) return true; } catch (_) {}
    try { return !!sessionStorage.getItem(key); } catch (_) { return false; }
  };
  const eligible = () => Date.now() >= start && Date.now() < end &&
    document.visibilityState === 'visible' && !opened() && !seen() &&
    !document.getElementById('baleti-voeux-2027');
  if (!eligible()) return;

  const photo = new Image(1200, 675);
  photo.alt = 'Scène fictive : des CRS sans casque et des personnes sans-abri dansent ensemble place de la Comédie à Montpellier.';
  photo.decoding = 'async';
  photo.fetchPriority = 'low';
  let cancelled = false;
  const cancelLoading = () => { cancelled = true; detachLoading(); };
  const detachLoading = () => {
    document.removeEventListener('pointerdown', cancelLoading, true);
    document.removeEventListener('keydown', cancelLoading, true);
    document.removeEventListener('visibilitychange', cancelLoading);
  };
  document.addEventListener('pointerdown', cancelLoading, true);
  document.addEventListener('keydown', cancelLoading, true);
  document.addEventListener('visibilitychange', cancelLoading);
  photo.onerror = detachLoading;
  photo.onload = async () => {
    try { await photo.decode(); } catch (_) { /* onload already confirms the image */ }
    detachLoading();
    if (cancelled || !eligible()) return;

    const style = document.createElement('style');
    style.textContent = `
      #baleti-voeux-2027{position:fixed;inset:0;z-index:180;overflow:hidden;display:grid;place-items:center;pointer-events:none;box-sizing:border-box;padding:12px;isolation:isolate}
      #baleti-voeux-2027 .voeux-card{position:relative;width:min(90vw,780px,calc((100vh - 110px)*1.62));width:min(90vw,780px,calc((100dvh - 110px)*1.62));max-width:100%;margin:0;border:2px solid #e7c780;border-radius:12px;overflow:hidden;background:#17151a;color:#fff4db;box-shadow:0 12px 38px #000b;text-align:center;animation:baleti2027dance 8s both;transform-origin:center;}
      #baleti-voeux-2027 img{display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:contain;background:#17151a;}
      #baleti-voeux-2027 figcaption{padding:9px 10px 10px;background:#17151a;color:#ffe1a0;}
      #baleti-voeux-2027 .voeux-message{display:block;font:800 clamp(19px,4.7vw,43px)/1.12 Georgia,serif;text-wrap:balance;letter-spacing:-.02em;}
      #baleti-voeux-2027 .voeux-credit{display:block;color:#e5dfd3;font:12px/1.35 Arial,sans-serif;margin-top:5px;}
      #baleti-voeux-2027 .voeux-close{pointer-events:auto;position:absolute;top:7px;right:7px;display:grid;place-items:center;width:44px;height:44px;border:1px solid #fff9;border-radius:50%;background:#17151ae8;color:white;font:30px/1 Arial,sans-serif;padding:0;cursor:pointer;}
      #baleti-voeux-2027 .voeux-close:focus-visible{outline:3px solid #ffe1a0;outline-offset:3px;}
      @keyframes baleti2027dance{0%{opacity:0;transform:translate3d(-105vw,11vh,0) rotate(-9deg) scale(.82)}12%{opacity:1}24%{opacity:1;transform:translate3d(0,-2vh,0) rotate(2deg) scale(1)}33%{transform:translate3d(0,0,0) rotate(-1deg)}43%,74%{opacity:1;transform:translate3d(0,0,0) rotate(0)}82%{opacity:1;transform:translate3d(3vw,-2vh,0) rotate(-2deg)}100%{opacity:0;transform:translate3d(105vw,-12vh,0) rotate(9deg) scale(.82)}}
      @media(prefers-reduced-motion:reduce){#baleti-voeux-2027 .voeux-card{animation:none;transform:none;opacity:1;}}
      @media(max-height:300px){#baleti-voeux-2027 .voeux-card{width:min(68vw,calc((100vh - 93px)*1.62));}#baleti-voeux-2027 .voeux-message{font-size:18px;}}
    `;
    const layer = document.createElement('aside');
    layer.id = 'baleti-voeux-2027';
    layer.setAttribute('aria-label', 'Vœux du Balèti Sauvage');
    const card = document.createElement('figure');
    card.className = 'voeux-card';
    const caption = document.createElement('figcaption');
    const message = document.createElement('strong');
    message.className = 'voeux-message';
    message.textContent = '2027, tout est possible !';
    const credit = document.createElement('small');
    credit.className = 'voeux-credit';
    credit.textContent = 'Image satirique générée par IA';
    caption.append(message, credit);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'voeux-close';
    close.setAttribute('aria-label', 'Fermer les vœux de 2027');
    close.textContent = '×';
    card.append(photo, caption, close);
    layer.append(card);

    const previousFocus = document.activeElement;
    let timer;
    const dismiss = () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', pointer, true);
      document.removeEventListener('keydown', keyboard, true);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', dismiss);
      const restore = document.activeElement === close;
      layer.remove();
      style.remove();
      if (restore) {
        const target = previousFocus && previousFocus !== document.body && previousFocus.isConnected
          ? previousFocus : document.getElementById('openMenu');
        target?.focus({preventScroll:true});
      }
    };
    const pointer = event => { if (!close.contains(event.target)) dismiss(); };
    const keyboard = event => { if (event.key === 'Escape' || opened() || (event.key !== 'Tab' && event.target !== close)) dismiss(); };
    const visibility = () => { if (document.visibilityState !== 'visible') dismiss(); };
    close.addEventListener('click', dismiss);
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', dismiss);
    document.head.append(style);
    document.body.append(layer);
    // Store only the fact that the card has appeared; no visitor identity or tracking.
    try { localStorage.setItem(key, '1'); } catch (_) {}
    try { sessionStorage.setItem(key, '1'); } catch (_) {}
    timer = setTimeout(dismiss, Math.max(0, Math.min(8000, end - Date.now())));
  };
  photo.src = 'assets/voeux-2027.webp';
})();
