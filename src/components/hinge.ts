/**
 * How far down the page the hinge of an upright Duo lies: in the middle of the window, not of the page. Safari's bar
 * takes the top of the upper half, 84 px, or 132 with its row of tabs. As an app on the Home Screen there is no bar.
 */
export function hinge(page: number, window: number): number {
  const bar = window - page;
  // While the phone unfolds, the window's height can still be that of the other screen.
  return Math.round((page - (bar >= 0 && bar <= 160 ? bar : 84)) / 2);
}
