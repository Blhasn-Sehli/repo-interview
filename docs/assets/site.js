// repo-interview site: theme, copy buttons, tabs, the hero question and the scroll behaviour.
// Everything here is progressive: without JavaScript the page is complete and readable.
// Motion for everyone; with reduced motion it is calmer (smaller amplitude), not removed.
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const amp = reduce ? 0.5 : 1;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// Light/dark switch. Black is the default; the choice is remembered.
$("#theme")?.addEventListener("click", () => {
  const root = document.documentElement;
  const next = root.dataset.theme === "light" ? "dark" : "light";
  if (next === "dark") delete root.dataset.theme; else root.dataset.theme = "light";
  try { localStorage.setItem("ri-theme", next); } catch {}
});

// Copy buttons: clipboard when allowed, otherwise select the text.
$$("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(btn.dataset.copy); btn.textContent = "Copied"; }
    catch {
      const r = document.createRange(); r.selectNodeContents(btn.previousElementSibling);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r); btn.textContent = "Selected";
    }
    setTimeout(() => (btn.textContent = "Copy"), 1600);
  });
});

// Tabs: click or arrow keys.
const tabs = $$('.tabs [role="tab"]');
function selectTab(tab) {
  tabs.forEach((t) => {
    const on = t === tab;
    t.setAttribute("aria-selected", on);
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
  });
}
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    selectTab(next);
    next.focus();
  });
});

// The hero question. The expected answer is ky's own assertion: t.is(getBodySize('😀'), 4).
const quiz = $("#quiz");
if (quiz) {
  const feedback = $("#feedback");
  const mark = $("#mark");
  const markPath = $("#mark-path");
  const hints = {
    "1": "That's how many characters you see. getBodySize counts bytes.",
    "2": "That's the UTF-16 length, what '😀'.length gives in JavaScript. getBodySize counts UTF-8 bytes.",
  };
  quiz.addEventListener("submit", (e) => {
    e.preventDefault();
    const guess = quiz.guess.value.trim();
    if (!guess) return;
    const right = guess === "4";
    markPath.setAttribute("d", right ? "M18 50 L38 70 L76 22" : "M22 22 L70 70 M70 22 L22 70");
    mark.classList.remove("show");
    void mark.getBoundingClientRect();
    mark.classList.add("show");
    const pen = document.createElement("span");
    pen.className = "pen";
    pen.textContent = right ? "Right, 4 bytes. " : hints[guess] ? "Not quite. " : "Not quite, it's 4. ";
    const line = document.createElement("span");
    line.textContent = right
      ? "The emoji takes 4 bytes in UTF-8, and that's what ky's test asserts."
      : `${hints[guess] || ""} Expected 4, from t.is(getBodySize('😀'), 4).`.trim();
    feedback.replaceChildren(pen, line);
  });
}

// Hero paper stack: tilts in 3D toward the pointer (mouse and pen only, never on touch).
const stack = $("[data-tilt]");
if (stack && matchMedia("(hover: hover) and (pointer: fine)").matches) {
  const hero = stack.closest(".hero");
  let frame = 0;
  hero.addEventListener("pointermove", (e) => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const r = stack.getBoundingClientRect();
      const x = (e.clientX - (r.left + r.width / 2)) / innerWidth;
      const y = (e.clientY - (r.top + r.height / 2)) / innerHeight;
      stack.classList.add("live");
      stack.style.setProperty("--ry", `${(-20 + x * 24 * amp).toFixed(2)}deg`);
      stack.style.setProperty("--rx", `${(12 - y * 16 * amp).toFixed(2)}deg`);
    });
  });
  hero.addEventListener("pointerleave", () => {
    stack.classList.remove("live");
    stack.style.removeProperty("--ry");
    stack.style.removeProperty("--rx");
  });
}

// Reading progress and the top bar, which steps aside while you read down.
const bar = $(".progress");
const header = $("header.top");
let lastY = scrollY;
let ticking = false;
function onScroll() {
  ticking = false;
  const y = scrollY;
  const max = document.documentElement.scrollHeight - innerHeight;
  bar?.style.setProperty("--p", max > 0 ? Math.min(1, y / max).toFixed(4) : 0);
  if (header) {
    header.classList.toggle("scrolled", y > 8);
    header.classList.toggle("away", y > 320 && y > lastY && !header.contains(document.activeElement));
  }
  lastY = y;
  litWords();
  followStory();
  tiltIn();
  cineGrow();
  moveGallery();
  window.howScroll?.();
  window.roadScroll?.();
}

// Videos play muted while on screen and pause when not. "Turn sound on" unmutes and keeps playing.
// Leaving the screen pauses it; coming back resumes from the same spot.
// If you paused it yourself, it stays paused until you press play.
$$("[data-video]").forEach((fig) => {
  const video = $("video", fig);
  const btn = $(".sound", fig);
  let userPaused = false;   // you pressed pause
  let pausing = false;      // we are pausing it because it left the screen
  let onScreen = false;
  video.addEventListener("pause", () => { if (!pausing && !video.ended) userPaused = true; pausing = false; });
  video.addEventListener("play", () => { userPaused = false; });
  const resume = () => { if (onScreen && !userPaused && video.paused && !video.ended) video.play().catch(() => {}); };
  new IntersectionObserver(([e]) => {
    onScreen = e.intersectionRatio >= 0.5;
    if (onScreen) resume();
    else if (e.intersectionRatio < 0.25 && !video.paused) { pausing = true; video.pause(); }
  }, { threshold: [0, 0.25, 0.5, 0.75, 1] }).observe(fig);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && !video.paused) { pausing = true; video.pause(); }
    else if (!document.hidden) resume();
  });
  btn?.addEventListener("click", () => {
    video.muted = false;
    if (video.ended || video.currentTime > video.duration - 1) video.currentTime = 0;
    video.play().catch(() => {});
    btn.setAttribute("aria-pressed", "true");
  });
  video.addEventListener("volumechange", () => btn?.setAttribute("aria-pressed", String(!video.muted)));
});

// Cinematic demo: grows from a tilted card to full width as it reaches the middle of the screen.
const cine = $(".cine-frame");
function cineGrow() {
  if (!cine) return;
  const r = cine.parentElement.getBoundingClientRect();
  // flat and full size by the time its top is 60% up the screen, well before you watch it
  const k = Math.min(1, Math.max(0, (innerHeight - r.top) / (innerHeight * 0.4)));
  cine.style.setProperty("--grow", (k * k * (3 - 2 * k)).toFixed(3));
}

// Sideways gallery: the section is as tall as the track is wide, and scrolling moves the track.
const hs = $(".hscroll");
const track = $(".hscroll-track");
const wide = matchMedia("(min-width: 961px)");
function sizeGallery() {
  if (!hs) return;
  if (!wide.matches) { hs.style.height = ""; track.style.removeProperty("--hx"); return; }
  const distance = Math.max(0, track.scrollWidth - innerWidth);
  hs.style.height = `${innerHeight + distance}px`;
  hs.dataset.distance = distance;
}
function moveGallery() {
  if (!hs || !wide.matches) return;
  const r = hs.getBoundingClientRect();
  const distance = +hs.dataset.distance || 0;
  const k = Math.min(1, Math.max(0, -r.top / Math.max(1, r.height - innerHeight)));
  track.style.setProperty("--hx", `${(-k * distance).toFixed(1)}px`);
}
sizeGallery();
addEventListener("resize", () => { sizeGallery(); moveGallery(); });
addEventListener("load", () => { sizeGallery(); moveGallery(); });

// Polish for mouse users: a soft light follows the cursor, and buttons lean toward it.
if (matchMedia("(hover: hover) and (pointer: fine)").matches) {
  const glow = document.createElement("div");
  glow.className = "glow-cursor";
  glow.setAttribute("aria-hidden", "true");
  document.body.prepend(glow);
  addEventListener("pointermove", (e) => {
    glow.style.setProperty("--cx", `${e.clientX}px`);
    glow.style.setProperty("--cy", `${e.clientY}px`);
  }, { passive: true });
  $$(".btn").forEach((b) => {
    b.addEventListener("pointermove", (e) => {
      const r = b.getBoundingClientRect();
      const x = (e.clientX - r.left - r.width / 2) / r.width;
      const y = (e.clientY - r.top - r.height / 2) / r.height;
      b.style.transform = `translate(${(x * 8 * amp).toFixed(1)}px, ${(y * 6 * amp).toFixed(1)}px)`;
    });
    b.addEventListener("pointerleave", () => { b.style.transform = ""; });
  });
}

// Big blocks lean back in 3D below the middle of the screen and straighten as they reach it.
const tilters = $$("[data-tilt-in]");
function tiltIn() {
  for (const el of tilters) {
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) continue;
    const k = Math.min(1, Math.max(0, (r.top - innerHeight * 0.25) / (innerHeight * 0.75)));
    el.style.setProperty("--tx", `${(k * 34 * amp).toFixed(2)}deg`);
    el.style.setProperty("--ts", (1 - k * 0.08 * amp).toFixed(3));
  }
}
addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });

// "Why" statement: words light up as it moves through the middle of the screen.
const why = $(".why");
let words = [];
if (why) {
  const text = why.textContent.trim();
  why.textContent = "";
  words = text.split(/\s+/).map((w) => {
    const s = document.createElement("span");
    s.className = "w";
    s.textContent = w + " ";
    why.append(s);
    return s;
  });
}
function litWords() {
  if (!why) return;
  const r = why.getBoundingClientRect();
  const start = innerHeight * 0.85;
  const end = innerHeight * 0.35;
  const t = Math.min(1, Math.max(0, (start - r.top) / (start - end + r.height * 0.6)));
  const n = Math.round(t * words.length);
  words.forEach((w, i) => w.classList.toggle("on", i < n));
}

// Reveal on scroll, once. Section heads and lists rise quietly; the verifier draws its strike.
const reveal = new IntersectionObserver((entries) => {
  entries.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add("in");
    reveal.unobserve(e.target);
    if (e.target.dataset.count !== undefined) countUp(e.target);
    $$("[data-count]", e.target).forEach(countUp);
  });
}, { rootMargin: "0px 0px -12% 0px", threshold: 0.15 });
$$(".rv, [data-reveal], [data-count]").forEach((el) => reveal.observe(el));

// Numbers count up to their measured value.
function countUp(el) {
  if (el.dataset.done) return;
  el.dataset.done = "1";
  const to = parseFloat(el.dataset.count);
  const dec = (el.dataset.count.split(".")[1] || "").length;
  const suffix = el.dataset.suffix || "";
  const t0 = performance.now();
  const dur = 1400;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - k, 4);
    el.textContent = (to * eased).toFixed(dec) + suffix;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// How it works: the pinned sheet follows the step in the middle of the screen.
const pin = $(".story-pin");
const storySteps = $$(".story-steps li");
function followStory() {
  if (!pin || !storySteps.length) return;
  const mid = innerHeight / 2;
  let best = storySteps[0];
  let bestDist = Infinity;
  for (const s of storySteps) {
    const r = s.getBoundingClientRect();
    const d = Math.abs(r.top + r.height / 2 - mid);
    if (d < bestDist) { bestDist = d; best = s; }
  }
  // the roadmap line runs from the first node to the last and fills up to the middle of the screen
  const list = storySteps[0].parentElement;
  const lr = list.getBoundingClientRect();
  const nodeY = (s) => { const n = s.querySelector(".node").getBoundingClientRect(); return n.top + n.height / 2; };
  const first = nodeY(storySteps[0]), last = nodeY(storySteps[storySteps.length - 1]);
  list.style.setProperty("--line-top", `${(first - lr.top).toFixed(0)}px`);
  list.style.setProperty("--line-bottom", `${(lr.bottom - last).toFixed(0)}px`);
  list.style.setProperty("--sp", Math.min(1, Math.max(0, (mid - first) / Math.max(1, last - first))).toFixed(3));
  const at = storySteps.indexOf(best);
  storySteps.forEach((s, i) => { s.classList.toggle("on", i === at); s.classList.toggle("done", i < at); });
  pin.dataset.step = best.dataset.step;
}

// How it works, roadmap: a curved road through the six stops. The scroll draws it in red,
// a dot travels along it, and each stop lights up when the dot reaches it.
const road = $("[data-road]");
if (road) {
  const svg = $(".road-svg", road);
  const base = $(".road-base", road);
  const fill = $(".road-fill", road);
  const dot = $(".road-dot", road);
  const halo = $(".road-halo", road);
  const stops = $$(".stop", road);
  let total = 0, table = [], stopLen = [];

  function build() {
    const box = road.getBoundingClientRect();
    const pts = stops.map((s) => {
      const n = $(".stop-node", s).getBoundingClientRect();
      return { x: n.left + n.width / 2 - box.left, y: n.top + n.height / 2 - box.top };
    });
    const narrow = innerWidth <= 760;
    let d = `M ${pts[0].x} ${pts[0].y - 40} L ${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], dy = b.y - a.y;
      const swing = narrow ? (i % 2 ? 14 : -14) : 0; // a gentle wiggle when the road is straight
      d += ` C ${a.x + swing} ${a.y + dy * 0.55}, ${b.x + swing} ${b.y - dy * 0.55}, ${b.x} ${b.y}`;
    }
    const last = pts[pts.length - 1];
    d += ` L ${last.x} ${last.y + 40}`;
    base.setAttribute("d", d);
    fill.setAttribute("d", d);
    total = fill.getTotalLength();
    fill.style.strokeDasharray = `${total} ${total}`;
    table = [];
    for (let l = 0; l <= total; l += 4) { const p = fill.getPointAtLength(l); table.push([l, p.x, p.y]); }
    stopLen = pts.map((p) => table.reduce((best, t) => (Math.abs(t[2] - p.y) < Math.abs(best[2] - p.y) ? t : best))[0]);
    update();
  }

  function update() {
    if (!table.length) return;
    const box = road.getBoundingClientRect();
    const target = innerHeight * 0.6 - box.top; // the dot sits a little below the middle of the screen
    let i = table.findIndex((t) => t[2] >= target);
    if (i < 0) i = table.length - 1;
    const [len, x, y] = table[Math.max(0, i)];
    const L = target <= table[0][2] ? 0 : len;
    fill.style.strokeDashoffset = `${(total - L).toFixed(1)}`;
    const p = L === 0 ? table[0] : [len, x, y];
    for (const c of [dot, halo]) { c.setAttribute("cx", p[1]); c.setAttribute("cy", p[2]); }
    let current = -1;
    stops.forEach((s, k) => { const on = stopLen[k] <= L + 2; s.classList.toggle("reached", on); if (on) current = k; });
    stops.forEach((s, k) => s.classList.toggle("current", k === current));
  }

  window.roadScroll = update;
  addEventListener("resize", build);
  addEventListener("load", build);
  if (document.fonts) document.fonts.ready.then(build);
  build();
}

// How it works, horizontal stepper: moves to the next step every few seconds while on screen,
// pauses while you point at it or use the keyboard, and you can click any step.
const hsteps = $("[data-steps]");
if (hsteps) {
  const buttons = $$(".hstep", hsteps);
  const list = $(".hsteps-list", hsteps);
  const preview = $(".hs-preview", hsteps);
  const desc = $(".hs-desc", hsteps);
  const MS = 5000;
  hsteps.style.setProperty("--hs-ms", `${MS}ms`);
  const section = hsteps.closest(".how-pin");
  const scrollMode = matchMedia("(min-height: 640px)");
  const pinned = () => !!section && scrollMode.matches;
  let at = 0, timer = 0, inView = false, hover = false;

  // Scroll mode: the line fills with the scroll and each step lights up as the line reaches it.
  window.howScroll = () => {
    if (!pinned()) return;
    const r = section.getBoundingClientRect();
    const k = Math.min(1, Math.max(0, -r.top / Math.max(1, r.height - innerHeight)));
    list.style.setProperty("--sp", k.toFixed(4));
    const i = Math.min(buttons.length - 1, Math.floor(k * (buttons.length - 1) + 0.12));
    if (i !== at || !buttons[at].classList.contains("on")) show(i);
  };
  function show(i, fromUser) {
    at = (i + buttons.length) % buttons.length;
    buttons.forEach((b, k) => {
      b.classList.toggle("on", k === at);
      b.classList.toggle("done", k < at);
      b.classList.remove("run");
      b.setAttribute("aria-selected", String(k === at));
      b.tabIndex = k === at ? 0 : -1;
    });
    if (!pinned()) list.style.setProperty("--sp", (at / (buttons.length - 1)).toFixed(3));
    preview.dataset.step = buttons[at].dataset.step;
    preview.setAttribute("aria-labelledby", buttons[at].id);
    desc.textContent = $(".hs-text", buttons[at]).textContent;
    if (fromUser) hover = true; // a click means you're reading: hold here until you move away
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    const b = buttons[at];
    if (pinned()) { b.classList.remove("run"); return; } // the scroll drives it, no timer
    if (!inView || hover) { hsteps.classList.add("paused"); return; }
    hsteps.classList.remove("paused");
    void b.offsetWidth; b.classList.add("run");
    timer = setTimeout(() => show(at + 1), MS);
  }
  buttons.forEach((b, i) => {
    b.addEventListener("click", () => {
      if (!pinned()) return show(i, true);
      // scroll to the point where this step is reached
      const top = section.getBoundingClientRect().top + scrollY;
      const span = section.offsetHeight - innerHeight;
      scrollTo({ top: top + span * (i / (buttons.length - 1)) * 0.98 + 2, behavior: "smooth" });
    });
    b.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      show(at + step, true);
      buttons[at].focus();
    });
  });
  hsteps.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") { hover = true; schedule(); } });
  hsteps.addEventListener("pointerleave", () => { hover = false; schedule(); });
  hsteps.addEventListener("focusout", (e) => { if (!hsteps.contains(e.relatedTarget)) { hover = false; schedule(); } });
  new IntersectionObserver(([e]) => { inView = e.isIntersecting; schedule(); }, { threshold: 0.4 }).observe(hsteps);
  scrollMode.addEventListener("change", () => { show(at); window.howScroll(); });
  show(0);
  window.howScroll();
}

// Docs table of contents: highlight the section being read.
const toc = $$(".toc a");
if (toc.length) {
  const map = new Map(toc.map((a) => [a.getAttribute("href").slice(1), a]));
  const spy = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      toc.forEach((a) => a.classList.remove("on"));
      map.get(e.target.id)?.classList.add("on");
    });
  }, { rootMargin: "-20% 0px -70% 0px" });
  map.forEach((_, id) => { const h = document.getElementById(id); if (h) spy.observe(h); });
}

onScroll();
