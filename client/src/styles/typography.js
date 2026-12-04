export const typography = {
  fontFamily: {
    sans: ['"Inter"', '"inter-fallback"', "system-ui", "sans-serif"],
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

export function getTypographyCssVariables(config = typography) {
  const vars = {};

  if (config.fontFamily?.sans) {
    vars["--type-font-sans"] = config.fontFamily.sans.join(", ");
  }

  for (const [scale, definition] of Object.entries(config.fontSize || {})) {
    const [size, meta = {}] = Array.isArray(definition) ? definition : [definition, {}];
    vars[`--type-text-${scale}`] = size;
    if (meta.lineHeight !== undefined) {
      vars[`--type-leading-${scale}`] = meta.lineHeight;
    }
    if (meta.letterSpacing !== undefined) {
      vars[`--type-tracking-${scale}`] = meta.letterSpacing;
    }
  }

  for (const [name, value] of Object.entries(config.fontWeight || {})) {
    vars[`--type-weight-${name}`] = String(value);
  }

  return vars;
}

export function applyTypography(config = typography, root = typeof document !== "undefined" ? document.documentElement : null) {
  if (!root) return {};
  const vars = getTypographyCssVariables(config);
  for (const [name, value] of Object.entries(vars)) {
    root.style.setProperty(name, value);
  }
  return vars;
}

export function getTextStyle(scale = "base", weight = "normal", config = typography) {
  const entry = config.fontSize?.[scale];
  const [fontSize, meta = {}] = Array.isArray(entry) ? entry : [entry || "1rem", {}];
  return {
    fontFamily: (config.fontFamily?.sans || []).join(", "),
    fontSize,
    lineHeight: meta.lineHeight,
    letterSpacing: meta.letterSpacing,
    fontWeight: config.fontWeight?.[weight] || weight,
  };
}
