import { useEffect, useState } from "react";

const DEFAULT_THRESHOLDS = [0, 0.05];

export function useElementInView(ref, options = {}) {
  const {
    threshold = DEFAULT_THRESHOLDS,
    rootMargin = "0px 0px -24px 0px",
    minHeightPx = 24,
  } = options;
  const [isInView, setIsInView] = useState(false);

  useEffect(() => {
    const element = ref?.current;
    if (!element) return undefined;

    const rootEl = element.closest("main") || null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) {
          setIsInView(false);
          return;
        }
        setIsInView(
          entry.intersectionRatio >= 0.05 || entry.intersectionRect.height >= minHeightPx
        );
      },
      {
        root: rootEl,
        threshold,
        rootMargin,
      }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, threshold, rootMargin, minHeightPx]);

  return isInView;
}
