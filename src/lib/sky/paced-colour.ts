/**
 * A colour told at most once in `ms`, the last one always, and its going (null) at once: for Telegram's header, which follows a sky
 * that is another one in every frame while the sun is moved by hand. Pure but for the timer it is given.
 */
export interface PacedColour {
  set: (colour: string | null) => void;
  /** Nothing more is told. */
  stop: () => void;
}

export function pacedColour(tell: (colour: string | null) => void, setTimer: (run: () => void, ms: number) => () => void, ms: number): PacedColour {
  let wanted: string | null = null;
  let told: string | null = null;
  let cancel: (() => void) | null = null;
  const stop = (): void => {
    cancel?.();
    cancel = null;
  };
  const show = (): void => {
    if (wanted === told) return;
    told = wanted;
    tell(told);
    if (told !== null) {
      cancel = setTimer(() => {
        cancel = null;
        show();
      }, ms);
    }
  };
  return {
    set: (colour) => {
      wanted = colour;
      if (colour === null) stop();
      if (!cancel) show();
    },
    stop,
  };
}
