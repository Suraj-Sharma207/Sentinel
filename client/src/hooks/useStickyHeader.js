import { useEffect, useRef, useState } from "react";

export function useStickyHeader() {
  const sentinelRef = useRef(null);
  const [isHeaderStuck, setIsHeaderStuck] = useState(false);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return undefined;
    const mainEl = sentinel.closest("main");

    const observer = new IntersectionObserver(
      ([entry]) => {
        const rootTop = entry.rootBounds ? entry.rootBounds.top : 0;
        setIsHeaderStuck(!entry.isIntersecting && entry.boundingClientRect.top <= rootTop + 1);
      },
      {
        root: mainEl || null,
        threshold: 0,
      }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  return { sentinelRef, isHeaderStuck };
}
