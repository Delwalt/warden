// `navigator.standalone` is iOS Safari's pre-standard flag, and iOS pushes only to
// installed PWAs.
export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}
