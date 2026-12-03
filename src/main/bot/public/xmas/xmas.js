// Shared helpers for the festive overlays: live data from Steez, snowfall, rolling numbers,
// sparkles and the snow cap. Every overlay also runs with ?demo=1 (sample data, no connection)
// for the previews on the OBS Overlays page.
(() => {
  const params = new URLSearchParams(location.search);
  const demo = params.has('demo');
  const fmt = (n) => (n == null ? '—' : Math.round(n).toLocaleString('en-US'));
  const img = (name) => `img/${name}.webp`;
  const rand = (a, b) => a + Math.random() * (b - a);

  /** One connection to the Steez overlay socket; handlers: { type: fn(data) }. */
  function live(handlers) {
    if (demo) return;
    let ws;
    const open = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onmessage = (ev) => {
        try {
          const { type, data } = JSON.parse(ev.data);
          handlers[type]?.(data);
        } catch {
          /* not ours */
        }
      };
      ws.onopen = () => handlers.open?.();
      ws.onclose = () => setTimeout(open, 3000);
    };
    open();
  }

  /** Live sub numbers: cb({ total, today }) now and whenever they change. */
  function subs(cb) {
    if (demo) {
      let s = { total: 1287, today: 9 };
      cb(s);
      setInterval(() => {
        const add = Math.random() < 0.25 ? 5 : 1;
        s = { total: s.total + add, today: s.today + add };
        cb(s);
      }, 3200);
      return;
    }
    const load = () => fetch('/overlay/subs/state').then((r) => r.json()).then(cb).catch(() => {});
    load();
    live({ subs: cb, open: load });
    setInterval(load, 60000);
  }

  /** Falling snow on a canvas. opts: { density (flakes per 100k px²), wind, maxSize, speed } */
  function snow(canvas, opts = {}) {
    const ctx = canvas.getContext('2d');
    const o = { density: 9, wind: 0.35, maxSize: 4.2, speed: 1, ...opts };
    let W = 0, H = 0, flakes = [], dpr = Math.min(2, window.devicePixelRatio || 1);
    const make = (top) => {
      const z = Math.random(); // depth: far flakes are small, faint and slow
      return { x: rand(0, W), y: top ? rand(-H, 0) : rand(0, H), r: 0.8 + z * o.maxSize, a: 0.35 + z * 0.6, vy: (0.35 + z * 1.1) * o.speed, sway: rand(0, Math.PI * 2), sw: rand(0.004, 0.012) };
    };
    const resize = () => {
      W = canvas.clientWidth; H = canvas.clientHeight;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(((W * H) / 100000) * o.density);
      flakes = Array.from({ length: n }, () => make(false));
    };
    resize();
    addEventListener('resize', resize);
    let last = performance.now();
    const tick = (now) => {
      const dt = Math.min(3, (now - last) / 16.67);
      last = now;
      ctx.clearRect(0, 0, W, H);
      for (const f of flakes) {
        f.sway += f.sw * dt;
        f.y += f.vy * dt;
        f.x += (Math.sin(f.sway) * 0.6 + o.wind) * dt;
        if (f.y - f.r > H) Object.assign(f, make(true), { y: -10 });
        if (f.x > W + 10) f.x = -10;
        if (f.x < -10) f.x = W + 10;
        const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r);
        g.addColorStop(0, `rgba(255,255,255,${f.a})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /** A drift of snow to lay along an edge: an SVG that stretches to its box. */
  function snowCap(seed = 1) {
    let s = seed * 9301 + 49297;
    const r = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
    let d = 'M0 30 L0 14 ';
    for (let x = 0; x <= 100; x += 6 + r() * 6) d += `Q${x - 3} ${4 + r() * 6} ${x} ${12 + r() * 6} `;
    d += 'L100 14 L100 30 Z';
    let drips = '';
    for (let i = 0; i < 6; i++) {
      const x = 6 + r() * 88, h = 4 + r() * 9;
      drips += `<path d="M${x - 1.4} 18 Q${x} ${18 + h} ${x + 1.4} 18 Z" fill="#fff"/>`;
    }
    return `<svg class="cap" viewBox="0 0 100 30" preserveAspectRatio="none"><defs><linearGradient id="cg${seed}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfeaf5"/></linearGradient></defs><path d="${d}" fill="url(#cg${seed})"/>${drips}</svg>`;
  }

  /** Rolling digits in el. Returns set(value). */
  function roll(el) {
    let cur = '';
    return (value) => {
      const text = fmt(value);
      if (text === cur) return;
      // rebuild the columns when the length changes, then slide every digit to its place
      if (text.length !== cur.length) {
        el.innerHTML = '';
        el.classList.add('roll');
        for (const ch of text) {
          if (/\d/.test(ch)) {
            const d = document.createElement('span');
            d.className = 'd';
            d.innerHTML = `<span>${'0123456789'.split('').map((n) => `<i>${n}</i>`).join('')}</span>`;
            el.append(d);
          } else {
            const s = document.createElement('span');
            s.className = 'sep';
            s.textContent = ch;
            el.append(s);
          }
        }
      }
      const cols = el.children;
      [...text].forEach((ch, i) => {
        if (/\d/.test(ch)) cols[i].firstChild.style.transform = `translateY(${-Number(ch)}em)`;
      });
      cur = text;
    };
  }

  /** A burst of gold sparkles from the middle of el. */
  function sparkle(el, n = 18) {
    const r = el.getBoundingClientRect();
    for (let i = 0; i < n; i++) {
      const s = document.createElement('i');
      s.className = 'spark';
      const ang = rand(0, Math.PI * 2), dist = rand(40, 130);
      s.style.left = `${r.left + r.width / 2}px`;
      s.style.top = `${r.top + r.height / 2}px`;
      s.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
      s.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
      s.style.animationDelay = `${rand(0, 0.15)}s`;
      document.body.append(s);
      setTimeout(() => s.remove(), 1300);
    }
  }

  const bump = (el) => {
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  window.X = { params, demo, fmt, img, rand, live, subs, snow, snowCap, roll, sparkle, bump, esc };
})();
