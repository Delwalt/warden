import { Moon, Sun } from "lucide-react";

export type Theme = "dark" | "light";

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  window.localStorage.setItem("warden-theme", theme);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "light" ? "#f8fafc" : "#16171a");
}

export function ThemeToggle({
  theme,
  onChange,
}: {
  theme: Theme | null;
  onChange: (theme: Theme) => void;
}) {
  const ready = theme !== null;
  const next = theme === "light" ? "dark" : "light";
  const label = ready ? `Use ${next} theme` : "Theme";

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={!ready}
      onClick={() => onChange(next)}
      className="flex size-9 cursor-pointer items-center justify-center text-mute transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-fg/40 disabled:cursor-default"
    >
      {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}
