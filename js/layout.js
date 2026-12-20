// Which of the three layouts is showing. Keep these in step with the @media rules in styles.css.
//   wide:     map on the left, the readouts and Settings in a column on the right (computer, iPad sideways)
//   sideways: a phone held sideways: map on the left, a narrow column on the right, panels slide in from the right
//   upright:  everything else (phone, iPad upright): stacked cards, the A→B panel is a sheet from the bottom
// A big phone held sideways is over 900 px wide, so "wide" also needs some height, or it would get the computer
// layout with the phone layout on top of it.
export const SIDEWAYS = '(orientation: landscape) and (max-height: 520px)';
export const WIDE = '(min-width: 900px) and (min-height: 521px)';
export const isSideways = () => matchMedia(SIDEWAYS).matches;
export const isWide = () => matchMedia(WIDE).matches;
/** The A→B panel is a bottom sheet (with peek) only when upright */
export const isUpright = () => !isWide() && !isSideways();
