"use client";

import * as React from "react";
import {
  AnimatePresence,
  MotionConfig,
  motion,
  useMotionValue,
  useSpring,
  useTransform,
} from "motion/react";

export const CONSOLE_EASE: [number, number, number, number] = [0.16, 1, 0.3, 1];

export function ConsoleMotionRoot({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}

/**
 * Animates client-side route transitions smoothly WITHOUT ever emitting
 * `opacity: 0` on initial SSR HTML, ensuring zero-latency first paint.
 */
export function ConsolePageMotion({
  routeKey,
  children,
}: {
  routeKey: string;
  children: React.ReactNode;
}) {
  const mountedRef = React.useRef(false);
  const [hasNavigated, setHasNavigated] = React.useState(false);

  React.useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    setHasNavigated(true);
  }, [routeKey]);

  return (
    <motion.div
      key={routeKey}
      initial={hasNavigated ? { opacity: 0.55, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: CONSOLE_EASE }}
    >
      {children}
    </motion.div>
  );
}

export function ConsoleReveal({
  children,
  className,
  delay = 0,
}: {
  children: React.ReactNode;
  className?: string;
  delay?: number;
}) {
  return (
    <motion.div
      initial={false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, delay, ease: CONSOLE_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function ConsoleStagger({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      initial={false}
      animate="visible"
      variants={{
        hidden: {},
        visible: {
          transition: {
            staggerChildren: 0.035,
          },
        },
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function ConsoleStaggerItem({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      variants={{
        hidden: { opacity: 1, y: 0 },
        visible: {
          opacity: 1,
          y: 0,
          transition: { duration: 0.18, ease: CONSOLE_EASE },
        },
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/**
 * Tactile interactive surface with subtle compositor hover lift.
 */
export function ConsoleInteractiveRow({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      initial={false}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.16, ease: CONSOLE_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function ConsoleAnimatedList({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <AnimatePresence initial={false} mode="popLayout">
      <div className={className}>{children}</div>
    </AnimatePresence>
  );
}

/**
 * Smoothly springs integer counters when values change on the client,
 * while rendering the exact initial figure immediately on SSR.
 */
export function AnimatedNumber({
  value,
  suffix = "",
}: {
  value: number;
  suffix?: string;
}) {
  const motionVal = useMotionValue(value);
  const springVal = useSpring(motionVal, {
    stiffness: 260,
    damping: 28,
    mass: 0.7,
  });
  const display = useTransform(springVal, (latest) =>
    `${Math.round(latest)}${suffix}`
  );

  React.useEffect(() => {
    motionVal.set(value);
  }, [motionVal, value]);

  return <motion.span>{display}</motion.span>;
}
