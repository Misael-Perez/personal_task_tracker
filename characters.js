// =============================================================
// Walking characters
//
// Every character that can walk across the header is described here,
// as plain data. The engine in app.js ("Walking character engine") does
// the rest for ALL of them: walking back and forth, turning around,
// the tap-to-pet hop and heart, the Settings picker, Reduce Motion, and
// secret unlocks. To add a character, add one entry to CHARACTERS.
//
// There are two kinds:
//
// 1) type: "sprite": an image with the walk frames side by side
//    (a "sprite sheet"). The easiest kind to add: just an image and
//    numbers, no code. (User-made characters will be this kind too.)
//
//      {
//        name: "Hoodie",          // shown in Settings
//        emoji: "🧑",             // shown next to the name
//        type: "sprite",
//        src: "sprites/x.png",    // the sprite sheet (add it to FILES in sw.js
//                                 // so it works offline)
//        frames: 8,               // how many frames are in the sheet
//        width: 33,               // on-screen size of ONE frame, in px
//        height: 63.66,           //   (keep the image's frame proportions)
//        cycleMs: 900,            // time for one full walk cycle
//        speed: 26,               // walking speed, px per second
//        pauseMs: 0,              // optional: rest at each end before turning
//        outline: true,           // optional: faint light edge, for dark
//                                 // characters on dark backgrounds
//        secret: "<sha-256>",     // optional: locked until this phrase is
//                                 // typed in the task box (see below)
//      }
//
// 2) type: "svg": a drawing written in SVG code, whose parts are
//    animated by CSS (legs, tail...). More work, but very small and
//    sharp at any size. Its CSS lives in style.css under
//    "Character: <id>". Same fields as above minus src/frames/cycleMs,
//    plus `svg` (the drawing).
//
// Secret characters: `secret` holds the SHA-256 hash of the unlock
// phrase (never the phrase itself, since this file is public). Make one
// in Terminal with your phrase, lowercase:
//     printf '%s' "your phrase" | shasum -a 256
// =============================================================

const CAT_SVG = `
<svg viewBox="0 0 64 48" width="64" height="48" aria-hidden="true">
  <!-- shadow on the ground -->
  <ellipse class="cat-shadow" cx="31" cy="45" rx="20" ry="2.5"/>
  <!-- tail (sways from where it meets the body) -->
  <path class="cat-tail" d="M15 29 C5 28 3 15 9 9" fill="none" stroke="#E08A3C" stroke-width="5" stroke-linecap="round"/>
  <!-- legs: the two pairs step in turn -->
  <rect class="cat-leg leg-a" x="16" y="32" width="5" height="11" rx="2.5" fill="#E08A3C"/>
  <rect class="cat-leg leg-b" x="23" y="32" width="5" height="11" rx="2.5" fill="#F4A259"/>
  <rect class="cat-leg leg-b" x="36" y="32" width="5" height="11" rx="2.5" fill="#E08A3C"/>
  <rect class="cat-leg leg-a" x="43" y="32" width="5" height="11" rx="2.5" fill="#F4A259"/>
  <!-- body with stripes -->
  <ellipse cx="31" cy="29" rx="17" ry="9.5" fill="#F4A259"/>
  <path d="M25 20.5 q2 4 0 8 M31 20 q2 4.5 0 9 M37 20.5 q2 4 0 8" fill="none" stroke="#E08A3C" stroke-width="2" stroke-linecap="round"/>
  <!-- head -->
  <g class="cat-head">
    <path d="M40 15 L42 3.5 L48.5 11 Z" fill="#F4A259"/>
    <path d="M50 11 L56.5 3.5 L58 15 Z" fill="#F4A259"/>
    <path d="M42.5 12 L43.3 6.5 L46.5 10.5 Z" fill="#FFB5B5"/>
    <path d="M52 10.5 L55.5 6.5 L56 12 Z" fill="#FFB5B5"/>
    <circle cx="49" cy="19" r="10.5" fill="#F4A259"/>
    <g class="cat-eyes" fill="#2B2B2B">
      <ellipse cx="45.5" cy="18" rx="1.4" ry="1.9"/>
      <ellipse cx="53" cy="18" rx="1.4" ry="1.9"/>
    </g>
    <circle cx="43.5" cy="22" r="1.8" fill="#FF9AA2" opacity="0.6"/>
    <circle cx="55" cy="22" r="1.8" fill="#FF9AA2" opacity="0.6"/>
    <path d="M48.2 21.2 h2 l-1 1.2 z" fill="#E86A7A"/>
    <path d="M47.3 23.2 q1 1 1.9 0 q0.9 1 1.9 0" fill="none" stroke="#2B2B2B" stroke-width="0.8" stroke-linecap="round"/>
  </g>
</svg>`;

// The order here is the order in Settings. The first one is the default.
const CHARACTERS = {
  cat: {
    name: "Cat",
    emoji: "🐱",
    type: "svg",
    svg: CAT_SVG,
    width: 64,
    height: 48,
    speed: 70,
    pauseMs: 1000,
  },

  guy: {
    name: "Hoodie",
    emoji: "🧑",
    type: "sprite",
    src: "sprites/boy-walk.png", // 8 frames of 99x191px (made with ChatGPT)
    frames: 8,
    width: 33,
    height: 33 * 191 / 99, // keep the frame's proportions
    cycleMs: 900,
    speed: 26,
    outline: true,
    // unlock phrase: "hello hoodie" (change it: see the top of this file)
    secret: "2b94517810ec26fa31624017fd79a808b5ca95c7a46aa4af1b32bb6f8d51f0fa",
  },
};

const DEFAULT_CHARACTER = Object.keys(CHARACTERS)[0];
