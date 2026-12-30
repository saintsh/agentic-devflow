import type { SVGProps } from "react";

export type IconName =
  | "inbox"
  | "list"
  | "board"
  | "rocket"
  | "chart"
  | "settings"
  | "search"
  | "command"
  | "activity"
  | "sun"
  | "moon"
  | "chevronRight"
  | "chevronDown"
  | "chevronLeft"
  | "close"
  | "check"
  | "checkCircle"
  | "alert"
  | "xCircle"
  | "circle"
  | "clock"
  | "play"
  | "refresh"
  | "external"
  | "panel"
  | "pin"
  | "filter"
  | "plus"
  | "rows"
  | "eye"
  | "bug"
  | "package"
  | "link"
  | "copy"
  | "sparkles"
  | "user"
  | "monitor"
  | "shield"
  | "branch"
  | "message"
  | "book"
  | "zap"
  | "terminal"
  | "arrowRight"
  | "more"
  | "keyboard"
  | "loader"
  | "info"
  | "folder"
  | "target"
  | "layers"
  | "trendUp"
  | "bell"
  | "archive"
  | "unpin";

const paths: Record<IconName, React.ReactNode> = {
  inbox: (
    <>
      <path d="M2.5 13.4c0-.6.1-1.1.34-1.65l2.68-6.12A2.75 2.75 0 0 1 8.04 4h7.92a2.75 2.75 0 0 1 2.52 1.63l2.68 6.12c.24.55.34 1.05.34 1.65V17a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3z" />
      <path d="M2.7 12.5h4.4c.65 0 1.05.22 1.38.83l.47.92c.28.53.74.75 1.35.75h3.4c.61 0 1.07-.22 1.35-.75l.47-.92c.33-.61.73-.83 1.38-.83h4.4" />
    </>
  ),
  list: (
    <>
      <path d="M8 6h12M8 12h12M8 18h12" />
      <path d="M4 6h.01M4 12h.01M4 18h.01" />
    </>
  ),
  board: (
    <>
      <rect x="3" y="3.5" width="18" height="17" rx="3.5" />
      <path d="M7.5 8v5M12 8v8m4.5-8v3" />
    </>
  ),
  rocket: (
    <>
      <path d="M6.7 12.8C9.3 6.5 14.5 3 20.1 3a.9.9 0 0 1 .9.9c0 5.6-3.5 10.8-9.8 13.4z" />
      <path d="M9.9 7.6 7 7.9a3 3 0 0 0-1.9 1L2.7 12l4 .8m9.7 1.3-.3 2.9a3 3 0 0 1-1 1.9L12 21.3l-.8-4M5.6 15.7a4 4 0 0 0-2.4 5.1 4 4 0 0 0 5.1-2.4" />
      <circle cx="14.75" cy="9.25" r="1.7" />
    </>
  ),
  chart: (
    <>
      <path d="M10 4a8.6 8.6 0 1 0 10 10h-8.5A1.5 1.5 0 0 1 10 12.5z" />
      <path d="M14 2.5a8.5 8.5 0 0 1 7.5 7.5H15a1 1 0 0 1-1-1z" />
    </>
  ),
  settings: (
    <>
      <path d="M10.9 2.5h2.2a1.4 1.4 0 0 1 1.36 1.06l.34 1.38 1.9 1.1 1.36-.4a1.4 1.4 0 0 1 1.6.65l1.1 1.9a1.4 1.4 0 0 1-.24 1.73L19.5 10.9v2.2l1.02.98c.47.45.57 1.17.24 1.73l-1.1 1.9a1.4 1.4 0 0 1-1.6.65l-1.36-.4-1.9 1.1-.34 1.38a1.4 1.4 0 0 1-1.36 1.06h-2.2a1.4 1.4 0 0 1-1.36-1.06l-.34-1.38-1.9-1.1-1.36.4a1.4 1.4 0 0 1-1.6-.65l-1.1-1.9a1.4 1.4 0 0 1 .24-1.73l1.02-.98v-2.2l-1.02-.98a1.4 1.4 0 0 1-.24-1.73l1.1-1.9a1.4 1.4 0 0 1 1.6-.65l1.36.4 1.9-1.1.34-1.38A1.4 1.4 0 0 1 10.9 2.5Z" />
      <circle cx="12" cy="12" r="3.25" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  command: (
    <>
      <path d="M9 6a3 3 0 10-3 3h12a3 3 0 10-3-3v12a3 3 0 103-3H6a3 3 0 103 3z" />
    </>
  ),
  activity: <path d="M3 12h4l2.5-7 5 14L17 12h4" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 15.2A8.5 8.5 0 018.8 4 8.5 8.5 0 1020 15.2z" />,
  chevronRight: <path d="M9 5l7 7-7 7" />,
  chevronDown: <path d="M5 9l7 7 7-7" />,
  chevronLeft: <path d="M15 5l-7 7 7 7" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.8 2.8L16.5 9" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5l9.5 16.5h-19z" />
      <path d="M12 9v4.5M12 17h.01" />
    </>
  ),
  xCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </>
  ),
  circle: <circle cx="12" cy="12" r="8" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  play: <path d="M8 5.5l11 6.5-11 6.5z" />,
  refresh: (
    <>
      <path d="M20 7v5h-5M4 17v-5h5" />
      <path d="M6.1 8.2A7 7 0 0118.8 10M17.9 15.8A7 7 0 015.2 14" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v5H5V6h5" />
    </>
  ),
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </>
  ),
  pin: (
    <>
      <path d="M9 4h6l-1 5 3 3v2H7v-2l3-3z" />
      <path d="M12 14v6" />
    </>
  ),
  unpin: (
    <>
      <path d="M9 4h6l-1 5 3 3v2H7v-2l3-3z" />
      <path d="M12 14v6M4 4l16 16" />
    </>
  ),
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  plus: <path d="M12 5v14M5 12h14" />,
  rows: (
    <>
      <rect x="4" y="5" width="16" height="4" rx="1" />
      <rect x="4" y="15" width="16" height="4" rx="1" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
  bug: (
    <>
      <rect x="7" y="7" width="10" height="12" rx="5" />
      <path d="M9 7a3 3 0 016 0M4 11h3M17 11h3M4 16h3M17 16h3M12 8v11" />
    </>
  ),
  package: (
    <>
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
      <path d="M4 7.5l8 4.5 8-4.5M12 12v9" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 007.5.5l2-2a5 5 0 00-7-7l-1.2 1.2" />
      <path d="M14 11a5 5 0 00-7.5-.5l-2 2a5 5 0 007 7L12.7 18" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" />
    </>
  ),
  sparkles: (
    <>
      <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z" />
      <path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8zM5 15l.7 1.8 1.8.7-1.8.7L5 20l-.7-1.8-1.8-.7 1.8-.7z" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0116 0" />
    </>
  ),
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
      <path d="M8.5 12l2.4 2.4 4.6-4.8" />
    </>
  ),
  branch: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="8" r="2" />
      <path d="M6 7v10M18 10c0 4-6 3-10 5" />
    </>
  ),
  message: (
    <>
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9h8M8 12.5h5" />
    </>
  ),
  book: (
    <>
      <path d="M4 5.5A2.5 2.5 0 016.5 3H20v15H6.5A2.5 2.5 0 004 20.5z" />
      <path d="M4 20.5A2.5 2.5 0 016.5 18H20v3H6.5A2.5 2.5 0 014 20.5zM8 7h8M8 11h6" />
    </>
  ),
  zap: <path d="M13 2L4 14h6l-1 8 9-12h-6z" />,
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 9l3 3-3 3M12 15h5" />
    </>
  ),
  arrowRight: <path d="M4 12h16M14 6l6 6-6 6" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1" fill="currentColor" />
      <circle cx="12" cy="12" r="1" fill="currentColor" />
      <circle cx="19" cy="12" r="1" fill="currentColor" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M7 14h10" />
    </>
  ),
  loader: <path d="M12 3a9 9 0 019 9" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  folder: <path d="M3 6a2 2 0 012-2h4l2 2h8a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2z" />,
  target: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3l9 5-9 5-9-5z" />
      <path d="M3 12l9 5 9-5M3 16l9 5 9-5" />
    </>
  ),
  trendUp: (
    <>
      <path d="M3 17l6-6 4 4 8-9" />
      <path d="M15 6h6v6" />
    </>
  ),
  bell: (
    <>
      <path d="M6 17V11a6 6 0 0112 0v6l2 2H4z" />
      <path d="M10 21h4" />
    </>
  ),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="5" rx="1" />
      <path d="M5 9v10a1 1 0 001 1h12a1 1 0 001-1V9M10 13h4" />
    </>
  ),
};

export function Icon({
  name,
  size = 18,
  strokeWidth = 1.7,
  className,
  ...rest
}: { name: IconName; size?: number; strokeWidth?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `icon ${className}` : "icon"}
      {...rest}
    >
      {paths[name]}
    </svg>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <Icon name="loader" size={size} className="spin" aria-hidden="true" />;
}
