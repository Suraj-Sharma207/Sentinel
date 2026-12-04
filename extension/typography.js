(() => {
  "use strict";

  const typography = {
    fontFamily: {
      sans: ['"Inter"', "-apple-system", "BlinkMacSystemFont", "sans-serif"],
    },
    fontSize: {
      xs: ["0.75rem", { lineHeight: "1rem", letterSpacing: "0.02em" }],
      sm: ["0.875rem", { lineHeight: "1.25rem", letterSpacing: "0.01em" }],
      base: ["1rem", { lineHeight: "1.5rem", letterSpacing: "-0.01em" }],
      lg: ["1.125rem", { lineHeight: "1.75rem", letterSpacing: "-0.015em" }],
      xl: ["1.25rem", { lineHeight: "1.75rem", letterSpacing: "-0.02em" }],
      "2xl": ["1.5rem", { lineHeight: "2rem", letterSpacing: "-0.025em" }],
      "3xl": ["1.875rem", { lineHeight: "2.25rem", letterSpacing: "-0.025em" }],
      "4xl": ["2.25rem", { lineHeight: "2.5rem", letterSpacing: "-0.025em" }],
      "5xl": ["3rem", { lineHeight: "1", letterSpacing: "-0.03em" }],
    },
    fontWeight: {
      normal: "400",
      medium: "500",
      semibold: "600",
      bold: "700",
    },
  };

  function applyTypography(config = typography, root = document.documentElement) {
    if (!root) return;
    if (config.fontFamily && Array.isArray(config.fontFamily.sans)) {
      root.style.setProperty("--type-font-sans", config.fontFamily.sans.join(", "));
    }
    for (const [scale, definition] of Object.entries(config.fontSize || {})) {
      const [size, meta = {}] = Array.isArray(definition) ? definition : [definition, {}];
      root.style.setProperty(`--type-text-${scale}`, size);
      if (meta.lineHeight !== undefined) {
        root.style.setProperty(`--type-leading-${scale}`, meta.lineHeight);
      }
      if (meta.letterSpacing !== undefined) {
        root.style.setProperty(`--type-tracking-${scale}`, meta.letterSpacing);
      }
    }
    for (const [name, value] of Object.entries(config.fontWeight || {})) {
      root.style.setProperty(`--type-weight-${name}`, String(value));
    }
  }

  applyTypography();
  window.SentinelTypography = { typography, applyTypography };
})();
