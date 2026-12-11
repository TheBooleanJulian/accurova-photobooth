import type { CSSProperties } from 'react';

/**
 * Decorative motion for the welcome screen: slowly rising "red dots", two
 * drifting glows, and a floating logo with an occasional sheen. Pure CSS
 * (transform and opacity only) so it stays smooth on the iPad while the
 * segmentation model loads. Everything is aria-hidden and ignores touches;
 * prefers-reduced-motion turns it off (index.css).
 */

const PARTICLE_COUNT = 22;

/** Small deterministic generator: the same layout on every load, no hydration surprises. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

interface Particle {
  left: number;
  size: number;
  rise: number;
  sway: number;
  delay: number;
  opacity: number;
  kind: 'dot' | 'ring' | 'spark';
}

const PARTICLES: Particle[] = (() => {
  const rand = seeded(1965); // Singapore's independence year
  return Array.from({ length: PARTICLE_COUNT }, (_, i) => {
    const kindRoll = rand();
    return {
      left: (i / PARTICLE_COUNT) * 100 + rand() * (100 / PARTICLE_COUNT),
      size: 6 + rand() * 14,
      rise: 16 + rand() * 14,
      sway: 4 + rand() * 4,
      delay: -rand() * 30,
      opacity: 0.12 + rand() * 0.22,
      kind: kindRoll < 0.6 ? 'dot' : kindRoll < 0.85 ? 'ring' : 'spark',
    };
  });
})();

export function WelcomeBackdrop() {
  return (
    <div aria-hidden="true" className="k-ambience pointer-events-none absolute inset-0 overflow-hidden">
      <div className="k-glow k-glow-a" />
      <div className="k-glow k-glow-b" />
      {PARTICLES.map((p, i) => (
        <span
          key={i}
          className="k-rise"
          style={{ left: `${p.left}%`, animationDuration: `${p.rise}s`, animationDelay: `${p.delay}s` } as CSSProperties}
        >
          <span
            className={`k-sway k-${p.kind}`}
            style={
              {
                width: p.size,
                height: p.size,
                animationDuration: `${p.sway}s`,
                '--k-particle-opacity': p.opacity,
              } as CSSProperties
            }
          />
        </span>
      ))}
    </div>
  );
}

/** The template logo, floating gently, with a light sheen masked to the logo's shape. */
export function FloatingLogo({ src, alt }: { src: string; alt: string }) {
  const mask = `url("${src}")`;
  return (
    <div className="k-ambience k-float relative w-[min(78vw,36rem)]">
      <img src={src} alt={alt} className="block w-full" />
      <div
        aria-hidden="true"
        className="k-sheen pointer-events-none absolute inset-0"
        style={{ WebkitMaskImage: mask, maskImage: mask } as CSSProperties}
      />
    </div>
  );
}
