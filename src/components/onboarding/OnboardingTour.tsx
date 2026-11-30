"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ONBOARDING_RESTART_EVENT,
  ONBOARDING_STORAGE_KEY,
  TOUR_STEPS,
  type TourActivate,
  type TourStep,
} from "./tourSteps";

// The backdrop dim is the box-shadow spread around the cutout, so the "hole" really shows the page.
const DIM_SHADOW = "0 0 0 9999px rgba(0, 0, 0, 0.78)";

// Placement assumes the card is at most this tall (it measures ~220px with two body lines), so flipping above/below by this threshold never overlaps the target.
const CARD_MAX_HEIGHT = 280;
const CARD_GAP = 12;

// Pages render inside Suspense and the Settings cards only appear once /api/settings returns, so target acquisition retries across frames instead of giving up on the first paint.
const FIND_TIMEOUT_MS = 4000;

// Snappy with a hair of overshoot - retargeted every frame while scroll-tracking, so it must stay stiff enough to keep up with the smooth scrollIntoView it follows.
const SPOTLIGHT_SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;

// Forward steps slide in from the right, Back steps from the left; MotionConfig strips the transform under prefers-reduced-motion, leaving a plain crossfade.
const CARD_VARIANTS = {
  enter: (dir: number) => ({ opacity: 0, x: dir >= 0 ? 28 : -28 }),
  center: { opacity: 1, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: dir >= 0 ? -28 : 28 }),
};

interface RectState {
  top: number;
  left: number;
  width: number;
  height: number;
  mobile: boolean;
}

function findVisible(selector: string): HTMLElement | null {
  // Same data-tour attribute can exist twice (e.g. the Manage button renders for both layouts), and a display:none twin must not win - pick the first instance actually on screen.
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    if (el.getClientRects().length > 0) return el;
  }
  return null;
}

function readRect(el: HTMLElement): RectState {
  const r = el.getBoundingClientRect();
  return {
    top: r.top,
    left: r.left,
    width: r.width,
    height: r.height,
    mobile: window.innerWidth < 640,
  };
}

function clickIfNeeded({ selector, attr }: TourActivate) {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return;
  if (attr && el.getAttribute(attr) === "true") return;
  el.click();
}

/**
 * The first-run onboarding tour: a spotlight overlay that walks new users across all five pages.
 * Mounted once in the root layout (like ChatWidget) so it survives route navigation - steps move
 between pages by pushing the step's route and then spotlighting the target once it appears.
**/
export default function OnboardingTour() {
  const router = useRouter();
  const pathname = usePathname();
  const reducedMotion = useReducedMotion();
  const [phase, setPhase] = useState<"idle" | "active">("idle");
  const [stepIndex, setStepIndex] = useState(0);
  const [rect, setRect] = useState<RectState | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  // Tells "waiting for a navigation the tour itself started" apart from the user clicking a nav link mid-step - only the latter should drag the tour to that page's first step.
  const pendingRoute = useRef<string | null>(null);
  /**
   * Drives the directional card slide: +1 = came from "Next", -1 = came from "Back".
   * State, not a ref: the variant resolver reads it during render, and it always changes alongside stepIndex.
  **/
  const [direction, setDirection] = useState(1);

  const step: TourStep | undefined = phase === "active" ? TOUR_STEPS[stepIndex] : undefined;

  const endTour = useCallback(() => {
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "done");
    } catch (err) {
      console.error("Could not persist the onboarding-completed flag", err);
    }
    pendingRoute.current = null;
    setPhase("idle");
    setRect(null);
  }, []);

  const startTour = useCallback(
    (fromIndex: number) => {
      const first = TOUR_STEPS[fromIndex];
      pendingRoute.current = first.route;
      setDirection(1);
      setStepIndex(fromIndex);
      setRect(null);
      setPhase("active");
      // window.location instead of the usePathname value keeps this correct when the tour is restarted from Settings while sitting on a page the first step isn't defined for.
      if (window.location.pathname !== first.route) router.push(first.route);
    },
    [router],
  );

  useEffect(() => {
    let done = false;
    try {
      done = window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === "done";
    } catch (err) {
      // Unreadable storage (privacy mode, blocked cookies) must not wedge the check - treat as unseen.
      console.error("Could not read the onboarding-completed flag", err);
    }
    if (done) return;
    // Give the first page a moment to paint before dimming it.
    const timer = setTimeout(() => startTour(0), 800);
    return () => clearTimeout(timer);
  }, [startTour]);

  useEffect(() => {
    const onRestart = () => {
      try {
        window.localStorage.removeItem(ONBOARDING_STORAGE_KEY);
      } catch (err) {
        console.error("Could not clear the onboarding-completed flag", err);
      }
      startTour(0);
    };
    window.addEventListener(ONBOARDING_RESTART_EVENT, onRestart);
    return () => window.removeEventListener(ONBOARDING_RESTART_EVENT, onRestart);
  }, [startTour]);

  /**
   * Step reveal. Waits for the step's route, clicks any activate targets (so manage/list tabs open as if the user pressed them),
   * then scrolls the target into view and measures it - retrying each frame until the element exists, since pages mount inside Suspense and cards load their data async.
   * All state updates happen inside rAF/timeouts: synchronous ones in an effect body are what react-hooks/set-state-in-effect exists to flag.
  **/
  useEffect(() => {
    if (!step) return;
    let cancelled = false;
    let raf = 0;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = performance.now();

    const attempt = () => {
      if (cancelled) return;
      if (pathname !== step.route) {
        // Manual navigation mid-step: follow the user to the first step on the route they landed on.
        if (pendingRoute.current === null) {
          const idx = TOUR_STEPS.findIndex((s) => s.route === pathname);
          if (idx >= 0 && idx !== stepIndex) {
            setDirection(Math.sign(idx - stepIndex) || 1);
            setRect(null);
            setStepIndex(idx);
          }
        }
        return;
      }
      pendingRoute.current = null;

      for (const action of step.activate ?? []) clickIfNeeded(action);

      const el = step.target ? findVisible(step.target) : null;
      if (step.target && !el) {
        if (performance.now() - startedAt < FIND_TIMEOUT_MS) {
          raf = requestAnimationFrame(attempt);
        } else {
          // Target never showed (e.g. a desktop-only control on a phone): degrade to a centered card instead of pointing a spotlight at nothing.
          setRect(null);
        }
        return;
      }

      if (el) {
        el.scrollIntoView({ block: "center", behavior: reducedMotion ? "auto" : "smooth" });
        setRect(readRect(el));
        // Smooth scrolling is still in flight when scrollIntoView returns; re-measure once it settles so the spotlight doesn't park at the pre-scroll position.
        if (!reducedMotion) {
          settleTimer = setTimeout(() => {
            if (cancelled || !step.target) return;
            const settled = findVisible(step.target);
            if (settled) setRect(readRect(settled));
          }, 350);
        }
      } else {
        setRect(null);
      }
    };
    raf = requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (settleTimer) clearTimeout(settleTimer);
    };
  }, [step, stepIndex, pathname, reducedMotion]);

  /**
   * Keep the spotlight glued to its target while the page (or an inner container, hence capture)
   * scrolls or the viewport resizes - including the smooth scroll the reveal effect just started.
  **/
  useEffect(() => {
    if (!step) return;
    const target = step.target;
    if (!target) return;
    let raf = 0;
    const reposition = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const el = findVisible(target);
        setRect(el ? readRect(el) : null);
      });
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [step]);

  useEffect(() => {
    if (phase !== "active") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Codebase convention: every layer listens on window and defers to the innermost dialog - if a foreign dialog is open (bulk-pick modal, chat panel), it owns the first Esc.
      const foreignDialog = [...document.querySelectorAll('[role="dialog"]')].some(
        (el) => el !== cardRef.current,
      );
      if (!foreignDialog) endTour();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, endTour]);

  const goTo = (index: number) => {
    const next = TOUR_STEPS[index];
    if (!next) return;
    setDirection(Math.sign(index - stepIndex) || 1);
    if (next.route !== pathname) {
      pendingRoute.current = next.route;
      router.push(next.route);
    }
    setRect(null);
    setStepIndex(index);
  };

  const isLast = stepIndex === TOUR_STEPS.length - 1;

  let cardLayerStyle: React.CSSProperties;
  if (rect === null) {
    cardLayerStyle = { position: "fixed", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 };
  } else if (rect.mobile) {
    cardLayerStyle = { position: "fixed", left: 12, right: 12, bottom: 16, display: "flex", justifyContent: "center" };
  } else {
    const width = Math.min(384, window.innerWidth - 24);
    const left = Math.min(
      Math.max(rect.left + rect.width / 2 - width / 2, CARD_GAP),
      Math.max(window.innerWidth - width - CARD_GAP, CARD_GAP),
    );
    const below = rect.top + rect.height;
    const spaceBelow = window.innerHeight - below;
    const spaceAbove = rect.top;
    if (spaceBelow >= CARD_MAX_HEIGHT + CARD_GAP) {
      cardLayerStyle = { position: "fixed", top: below + CARD_GAP, left, width };
    } else if (spaceAbove >= CARD_MAX_HEIGHT + CARD_GAP) {
      // Bottom-anchored so a card shorter than the assumed max hugs the target instead of floating.
      cardLayerStyle = { position: "fixed", bottom: window.innerHeight - rect.top + CARD_GAP, left, width };
    } else {
      // Target fills the viewport: clamp the card over it.
      const top = Math.min(
        Math.max(below + CARD_GAP, CARD_GAP),
        Math.max(window.innerHeight - CARD_MAX_HEIGHT - CARD_GAP, CARD_GAP),
      );
      cardLayerStyle = { position: "fixed", top, left, width };
    }
  }

  // Reduced motion collapses the spotlight glide and card slide to instant/opacity-only.
  const positionalTransition = reducedMotion ? { duration: 0 } : SPOTLIGHT_SPRING;

  const card = (
    <div
      ref={cardRef}
      role="dialog"
      aria-modal="true"
      aria-label="Onboarding tour"
      className="w-full max-w-sm rounded-xl border border-zinc-700 bg-zinc-900 p-4 shadow-2xl"
    >
      <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-400/90">
        Step {stepIndex + 1} of {TOUR_STEPS.length}
      </p>
      <h2 className="mt-1 text-base font-semibold text-zinc-100">{step?.title}</h2>
      <p className="mt-2 text-sm leading-relaxed text-zinc-400">{step?.body}</p>
      <div className="mt-4 flex items-center gap-2">
        {stepIndex > 0 && (
          <button
            type="button"
            onClick={() => goTo(stepIndex - 1)}
            className="h-9 rounded-lg px-3 text-sm text-zinc-400 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            Back
          </button>
        )}
        <button
          type="button"
          onClick={endTour}
          className="h-9 rounded-lg px-3 text-sm text-zinc-500 transition-colors hover:text-zinc-300"
        >
          Skip onboarding
        </button>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => (isLast ? endTour() : goTo(stepIndex + 1))}
          className="h-9 shrink-0 rounded-lg bg-emerald-500/20 px-4 text-sm font-medium text-emerald-300 ring-1 ring-emerald-500/40 transition-colors hover:bg-emerald-500/30"
        >
          {isLast ? "Finish" : "Next"}
        </button>
      </div>
    </div>
  );

  return (
    // The fade-out on tour end needs the tree alive through the exit, so AnimatePresence owns the idle/active switch instead of an early return.
    <AnimatePresence>
      {step && (
        <motion.div
          key="onboarding-tour"
          className="fixed inset-0 z-60"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <AnimatePresence initial={false}>
            {rect === null ? (
              <motion.div
                key="tour-dim"
                className="pointer-events-none fixed inset-0 bg-black/70"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
              />
            ) : (
              <motion.div
                key="tour-spotlight"
                className="pointer-events-none fixed inset-0"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                <motion.div
                  className="fixed rounded-xl"
                  style={{ boxShadow: DIM_SHADOW }}
                  initial={false}
                  animate={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
                  transition={positionalTransition}
                />
                <motion.div
                  className="fixed animate-[tour-pulse_2.5s_ease-in-out_infinite] rounded-xl border-2 border-emerald-400/70 motion-reduce:animate-none"
                  initial={false}
                  animate={{ top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: rect.height + 8 }}
                  transition={positionalTransition}
                />
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence mode="wait" custom={direction} initial={false}>
            <motion.div
              key={stepIndex}
              custom={direction}
              variants={CARD_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
              transition={reducedMotion ? { duration: 0.1 } : { duration: 0.18, ease: "easeOut" }}
              style={cardLayerStyle}
            >
              {card}
            </motion.div>
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
