"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { reducedMotion } from "./dot-scene";

type Dot = { x: number; y: number; r: number };
type Lens = { x: number; y: number; tx: number; ty: number; on: number; want: number; hit: number };

const lens = (): Lens => ({ x: 0, y: 0, tx: 0, ty: 0, on: 0, want: 0, hit: -1 });

/** One dot for every tool in the catalog. A lens follows the pointer and names the tool under it. */
export function ToolField({ slugs, highlight }: { slugs: string[]; highlight: number[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tags = useRef<(HTMLSpanElement | null)[]>([]);
  const router = useRouter();

  useEffect(() => {
    const c = canvas.current!;
    const g = c.getContext("2d")!;
    const hot = new Set(highlight);
    const still = reducedMotion();
    const user = lens();
    const roam = lens();
    const lenses = [user, roam];
    let dots: Dot[] = [];
    let pitch = 0;
    let w = 0;
    let h = 0;
    let raf = 0;
    let visible = false;
    let seen = 0;
    let last = 0;
    let touch = -1;

    const layout = () => {
      w = c.clientWidth;
      h = c.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      // the tightest grid that holds every tool
      let cols = Math.max(1, Math.round(Math.sqrt((slugs.length * w) / h)));
      while (Math.ceil(slugs.length / cols) * (w / cols) > h) cols++;
      pitch = w / cols;
      const rows = Math.ceil(slugs.length / cols);
      const top = (h - rows * pitch) / 2;
      dots = slugs.map((_, i) => {
        const row = Math.floor(i / cols);
        const inRow = row === rows - 1 ? slugs.length - row * cols : cols;
        return { x: w / 2 + ((i % cols) - (inRow - 1) / 2) * pitch, y: top + (row + 0.5) * pitch, r: hot.has(i) ? 0.2 : 0.15 };
      });
      if (!raf) draw(performance.now());
    };

    // the whole field floats on a slow swell, so its edges never form a box
    const float = (d: Dot, t: number) =>
      still ? d : { x: d.x + Math.sin(d.y * 0.011 + t * 0.7) * pitch * 0.35, y: d.y + Math.sin(d.x * 0.009 - t * 0.8) * pitch * 0.45 };

    const draw = (now: number) => {
      const t = now / 1000;
      const R = Math.max(110, Math.min(230, w * 0.15));
      const grow = still ? 1 : Math.min(1, (now - seen) / 1400);
      g.clearRect(0, 0, w, h);
      for (const l of lenses) l.hit = -1;
      const near = [1e9, 1e9];
      dots.forEach((d, i) => {
        const at = float(d, t);
        let { x, y } = at;
        // the field opens up from the middle
        const reach = Math.hypot(x - w / 2, y - h / 2) / Math.hypot(w / 2, h / 2);
        const born = Math.max(0, Math.min(1, (grow * 1.5 - reach) * 2.2));
        let r = d.r * pitch * born * (1 + (still ? 0 : 0.14 * Math.sin(t * 1.6 + x * 0.012 - y * 0.017)));
        let glow = 0;
        lenses.forEach((l, k) => {
          if (l.on < 0.01) return;
          const dx = at.x - l.x;
          const dy = at.y - l.y;
          const q = Math.hypot(dx, dy);
          if (q < near[k]) {
            near[k] = q;
            l.hit = i;
          }
          if (q > R) return;
          const f = (1 - q / R) ** 2 * l.on;
          x += dx * f * 0.75;
          y += dy * f * 0.75;
          r += pitch * 0.34 * f;
          glow = Math.max(glow, f);
        });
        const active = lenses.some((l) => l.hit === i && l.on > 0.4 && Math.hypot(at.x - l.x, at.y - l.y) < pitch);
        g.fillStyle = hot.has(i) ? "#1a16e0" : active ? "#1a16e0" : `rgb(${11 + glow * 15},${12 + glow * 10},${20 + glow * 180})`;
        g.beginPath();
        g.arc(x, y, Math.max(0, r), 0, 7);
        g.fill();
      });
      lenses.forEach((l, k) => {
        const el = tags.current[k];
        if (!el) return;
        const d = dots[l.hit] && float(dots[l.hit], t);
        if (!d || l.on < 0.35) {
          el.style.opacity = "0";
          return;
        }
        if (el.textContent !== slugs[l.hit]) el.textContent = slugs[l.hit];
        const half = el.offsetWidth / 2 + 8;
        const x = Math.max(half, Math.min(w - half, d.x));
        const y = Math.max(44, d.y - pitch * 0.62);
        el.style.opacity = "1";
        el.style.transform = `translate(${x}px,${y}px) translate(-50%,-100%)`;
      });
    };

    const loop = (now: number) => {
      raf = 0;
      if (!visible || document.hidden) return;
      const dt = Math.min(60, now - last || 16);
      last = now;
      const t = now / 1000;
      // left alone, the second lens wanders by itself
      roam.tx = w * (0.5 + 0.38 * Math.sin(t * 0.31));
      roam.ty = h * (0.5 + 0.32 * Math.sin(t * 0.47 + 1.3));
      roam.want = user.want ? 0 : 1;
      for (const l of lenses) {
        const k = 1 - Math.exp(-dt / 90);
        if (l.on < 0.02) {
          l.x = l.tx;
          l.y = l.ty;
        }
        l.x += (l.tx - l.x) * k;
        l.y += (l.ty - l.y) * k;
        l.on += (l.want - l.on) * k;
      }
      draw(now);
      raf = requestAnimationFrame(loop);
    };
    const wake = () => {
      if (!visible || document.hidden || raf) return;
      if (!seen) seen = performance.now();
      last = performance.now();
      raf = requestAnimationFrame(loop);
    };

    const at = (e: PointerEvent | MouseEvent) => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };
    const nearest = (x: number, y: number) => {
      const t = performance.now() / 1000;
      const far = dots.map((d) => {
        const p = float(d, t);
        return Math.hypot(p.x - x, p.y - y);
      });
      return far.indexOf(Math.min(...far));
    };
    const move = (e: PointerEvent) => {
      [user.tx, user.ty] = at(e);
      user.want = 1;
    };
    const leave = (e: PointerEvent) => {
      if (e.pointerType === "mouse") user.want = 0;
    };
    const click = (e: MouseEvent) => {
      const i = nearest(...at(e));
      // a finger has no hover: the first tap names the tool, the second opens it
      if ((e as PointerEvent).pointerType === "touch" && touch !== i) {
        touch = i;
        user.tx = dots[i].x;
        user.ty = dots[i].y;
        user.want = 1;
        return;
      }
      router.push(`/market/${slugs[i]}`);
    };

    const ro = new ResizeObserver(layout);
    ro.observe(c);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      wake();
    });
    io.observe(c);
    document.addEventListener("visibilitychange", wake);
    c.addEventListener("pointermove", move);
    c.addEventListener("pointerleave", leave);
    c.addEventListener("click", click);
    return () => {
      visible = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", wake);
      c.removeEventListener("pointermove", move);
      c.removeEventListener("pointerleave", leave);
      c.removeEventListener("click", click);
    };
  }, [slugs, highlight, router]);

  return (
    <div data-solid="soft" className="relative h-[560px] w-full overflow-hidden md:h-[640px]">
      <canvas ref={canvas} role="img" aria-label={`${slugs.length} dots, one for each tool`} className="block h-full w-full cursor-pointer" />
      {[0, 1].map((k) => (
        <span
          key={k}
          ref={(el) => {
            tags.current[k] = el;
          }}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 whitespace-nowrap rounded-full bg-fg px-3.5 py-1.5 font-mono text-[13px] text-white opacity-0"
        />
      ))}
    </div>
  );
}
