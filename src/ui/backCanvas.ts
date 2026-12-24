/**
 * backCanvas - Draw a 2D canvas off the page, then copy it over in one go.
 *
 * WHY: every time a canvas that sits ON the page gets a new `ctx.font`, the
 * browser first brings the whole page's styles up to date (the font could be
 * written in "em", which depends on them). In the middle of a frame that means
 * redoing work it was about to do anyway, and waiting for the previous frame
 * to be handed over: 1-2 ms each time, on the rail profile panels up to 60
 * times a second. A canvas that is not on the page has no styles to update, so
 * the same drawing there costs almost nothing. The copy is one cheap call.
 *
 *   const { ctx, show } = backCanvas(canvas);
 *   ...draw with ctx...
 *   show();
 */

export function backCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; show: () => void } {
  const back = document.createElement('canvas'); // never added to the page
  back.width = canvas.width;
  back.height = canvas.height;
  const ctx = back.getContext('2d')!;
  const screen = canvas.getContext('2d')!;
  return {
    ctx,
    show: () => {
      screen.clearRect(0, 0, canvas.width, canvas.height);
      screen.drawImage(back, 0, 0);
    },
  };
}
