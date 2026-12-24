const PATHS = {
  play: "M5 3.5v9l7.5-4.5z",
  stop: "M4 4h8v8H4z",
  pause: "M5.5 3.5v9M10.5 3.5v9",
  fork: "M4 13V9.5C4 6 12 7 12 3M4 9.5V3M9.8 5 12 2.8 14.2 5",
  rail: "M2.5 3h11v10h-11zM10 3v10",
  gear: "M8 5.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4zM8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6 5 5M11 11l1.4 1.4M12.4 3.6 11 5M5 11l-1.4 1.4",
  close: "m4 4 8 8M12 4l-8 8",
  left: "M10 3.5 5.5 8l4.5 4.5",
  right: "M6 3.5 10.5 8 6 12.5",
  search: "M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM10 10l3.5 3.5",
  compare: "M3 3h4v10H3zM9 3h4v10H9z",
  pin: "M6 2.5h4L9.5 7l2 2.5h-7l2-2.5zM8 9.5V14",
  trash: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5",
  check: "m3.5 8.5 3 3 6-7",
  inspect: "M3 6V3h3M10 3h3v3M6 13H3v-3M7.5 7.5 13.5 9.7l-2.6 1.2-1.2 2.6z",
  tilt: "M8 2.5 14 6 8 9.5 2 6zM2 6v3.5L8 13l6-3.5V6M8 9.5V13",
  fit: "M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3",
} as const;

export function Icon({ name, size = 15 }: { name: keyof typeof PATHS; size?: number }) {
  const solid = name === "play" || name === "stop";
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill={solid ? "currentColor" : "none"} stroke={solid ? "none" : "currentColor"} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}
