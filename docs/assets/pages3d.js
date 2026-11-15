// A spiral of exam pages turning in 3D, drawn on a canvas with no libraries.
// Every page is a question. One is red and struck through: the invented one the verifier drops.
// It turns slowly on its own, follows the scroll, and leans toward the pointer.
// You can also drag it to turn it. Stops drawing when off screen; with reduced motion it turns more slowly.

(() => {
  const canvas = document.querySelector("[data-pages3d]");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const amp = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.45 : 1;

  const N = 16; // pages
  const DROPPED = 6; // the invented question
  const pages = Array.from({ length: N }, (_, i) => ({
    phi: (i / N) * Math.PI * 2 * 1.35, // a bit more than one turn: a spiral, not a ring
    y: (i - (N - 1) / 2) * 30,
    lines: 4 + ((i * 7) % 4), // ruled lines with text, varied
  }));

  let w = 0, h = 0, dpr = 1, scale = 1;
  let spin = 0, tiltX = -0.32, tiltY = 0, targetX = -0.32, targetY = 0;
  let visible = false, raf = 0, last = 0;

  function size() {
    dpr = Math.min(2, devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    w = r.width; h = r.height;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    scale = Math.min(w / 720, h / 500);
  }

  function colors() {
    const s = getComputedStyle(document.documentElement);
    return { ink: s.getPropertyValue("--ink").trim() || "#fff", pen: s.getPropertyValue("--pen").trim() || "#ff5a4e", light: document.documentElement.dataset.theme === "light" };
  }

  // rotate around Y (spin), then X (tilt), then perspective-project
  function project(x, y, z, rotY, rotX) {
    const cy = Math.cos(rotY), sy = Math.sin(rotY);
    let x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
    const cx = Math.cos(rotX), sx = Math.sin(rotX);
    const y1 = y * cx - z1 * sx; z1 = y * sx + z1 * cx;
    const f = 1100 / (1100 + z1 + 420);
    return { x: w / 2 + x1 * f * scale, y: h / 2 + y1 * f * scale, z: z1, f };
  }

  function draw() {
    const c = colors();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const R = 330, PW = 118, PH = 156;
    const rotY = spin + tiltY, rotX = tiltX;

    const items = pages.map((p, i) => {
      const a = p.phi;
      const cxp = Math.sin(a) * R, czp = Math.cos(a) * R;
      const ux = Math.cos(a), uz = -Math.sin(a); // page faces outward, its width along the tangent
      const pt = (s, t) => project(cxp + ux * s, p.y + t, czp + uz * s, rotY, rotX);
      const center = project(cxp, p.y, czp, rotY, rotX);
      return { p, i, pt, depth: center.z };
    }).sort((a, b) => b.depth - a.depth); // far first

    for (const { p, i, pt, depth } of items) {
      const near = Math.max(0, Math.min(1, (420 - depth) / 840)); // 0 far .. 1 near
      const dropped = i === DROPPED;
      const color = dropped ? c.pen : c.ink;
      const alpha = 0.12 + near * 0.78;
      const hw = PW / 2, hh = PH / 2;
      const corners = [pt(-hw, -hh), pt(hw, -hh), pt(hw, hh), pt(-hw, hh)];

      // page fill so far pages are hidden behind near ones
      ctx.globalAlpha = 1;
      ctx.fillStyle = c.light ? `rgba(255,255,255,${0.55 + near * 0.4})` : `rgba(0,0,0,${0.55 + near * 0.4})`;
      ctx.beginPath();
      corners.forEach((q, k) => (k ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.closePath();
      ctx.fill();

      // glowing outline
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = (dropped ? 1.8 : 1.2) * (0.6 + near * 0.6);
      ctx.shadowColor = color;
      ctx.shadowBlur = c.light ? 0 : 6 + near * 14;
      ctx.stroke();

      // margin line and ruled text lines
      ctx.shadowBlur = c.light ? 0 : 4 * near;
      ctx.lineWidth = 0.9 * (0.6 + near * 0.6);
      const m1 = pt(-hw + 18, -hh + 10), m2 = pt(-hw + 18, hh - 10);
      ctx.globalAlpha = alpha * 0.55;
      ctx.beginPath(); ctx.moveTo(m1.x, m1.y); ctx.lineTo(m2.x, m2.y); ctx.stroke();
      ctx.globalAlpha = alpha * 0.85;
      for (let k = 0; k < p.lines; k++) {
        const t = -hh + 28 + k * 17;
        const len = k === p.lines - 1 ? 0.45 : 0.82;
        const a1 = pt(-hw + 26, t), a2 = pt(-hw + 26 + (PW - 38) * len, t);
        ctx.beginPath(); ctx.moveTo(a1.x, a1.y); ctx.lineTo(a2.x, a2.y); ctx.stroke();
      }

      // the dropped page gets crossed out by the red pen
      if (dropped) {
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = 2.6 * (0.6 + near * 0.6);
        ctx.shadowBlur = c.light ? 0 : 18;
        const s1 = pt(-hw + 6, -hh + 8), s2 = pt(hw - 6, hh - 8);
        const s3 = pt(hw - 6, -hh + 8), s4 = pt(-hw + 6, hh - 8);
        ctx.beginPath(); ctx.moveTo(s1.x, s1.y); ctx.lineTo(s2.x, s2.y); ctx.moveTo(s3.x, s3.y); ctx.lineTo(s4.x, s4.y); ctx.stroke();
      }
      ctx.shadowBlur = 0;
    }
    ctx.globalAlpha = 1;
  }

  function frame(now) {
    raf = 0;
    const dt = Math.min(50, now - (last || now));
    last = now;
    if (!dragging) spin += dt * 0.00018 * amp + velocity;
    velocity *= 0.94; // a flick keeps turning, then settles
    tiltX += (targetX - tiltX) * 0.06;
    tiltY += (targetY - tiltY) * 0.06;
    draw();
    if (visible) raf = requestAnimationFrame(frame);
  }

  function start() { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } }

  size();
  draw();
  addEventListener("resize", () => { size(); draw(); });
  new MutationObserver(draw).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  // drag to turn (mouse, pen or touch); vertical touch scrolling still scrolls the page
  let dragging = false, velocity = 0, dragX = 0;
  canvas.style.cursor = "grab";
  canvas.style.touchAction = "pan-y";
  canvas.addEventListener("pointerdown", (e) => {
    dragging = true; dragX = e.clientX; velocity = 0;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = "grabbing";
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const d = (e.clientX - dragX) * 0.006;
    spin += d; velocity = d * 0.5; dragX = e.clientX;
    start();
  });
  const release = () => { dragging = false; canvas.style.cursor = "grab"; };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) start();
  }).observe(canvas);

  // scrolling turns the spiral; the pointer leans it
  let lastY = scrollY;
  addEventListener("scroll", () => { spin += (scrollY - lastY) * 0.0016 * amp; lastY = scrollY; }, { passive: true });
  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    targetY = (e.clientX / innerWidth - 0.5) * 0.5;
    targetX = -0.32 + (e.clientY / innerHeight - 0.5) * 0.3;
  }, { passive: true });
})();
