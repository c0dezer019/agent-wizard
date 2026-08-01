"use strict";

const { truncate } = require("./util");

// ---------------------------------------------------------------------------
// Terminal rendering primitives (escape codes, colors, boxes)
// ---------------------------------------------------------------------------

const ESC = "\x1B[";
const reverse = (s) => `${ESC}7m${s}${ESC}0m`;
const bold = (s) => `${ESC}1m${s}${ESC}0m`;
const dim = (s) => `${ESC}2m${s}${ESC}0m`;
const yellow = (s) => `${ESC}33m${s}${ESC}0m`;

// 24-bit foreground color, e.g. fg("#4F8EF7", "text"). Foreground only —
// deliberately no background-paint counterpart (see lib/provider.js palette
// comment): reverse()/finalizeFrame()'s ESC[K-per-line repaint and the
// ESC[0m every nested helper here already emits make a painted background
// unreliable without a larger rework, so provider color stays accent-only.
function fg(hex, s) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  if (!m) return s;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return `${ESC}38;2;${r};${g};${b}m${s}${ESC}0m`;
}

const clearScreen = () => `${ESC}2J${ESC}H`;
const frameHome = () => `${ESC}H`;
function finalizeFrame(out) {
  return out.split("\n").join(`${ESC}K\n`) + `${ESC}J`;
}

const BOX = { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─" };

// `accent`, if given (a "#rrggbb" hex string), colors the label text instead
// of just bolding it — used for the header title so it carries the active
// provider's palette accent (see lib/provider.js).
function buildLabeledBorder(leftCorner, rightCorner, label, width, leftPad, accent) {
  const dashColor = accent ? (s) => fg(accent, s) : dim;
  if (!label)
    return dashColor(leftCorner + BOX.h.repeat(width - 2) + rightCorner);
  const pad = Math.min(Math.max(0, leftPad || 0), Math.max(0, width - 3));
  const maxLabelBar = Math.max(0, width - 3 - pad);
  const labelBar = truncate(` ${label} `, maxLabelBar);
  const dashes = Math.max(0, maxLabelBar - labelBar.length);
  return (
    dashColor(leftCorner + BOX.h.repeat(1 + pad)) +
    (accent ? fg(accent, bold(labelBar)) : bold(labelBar)) +
    dashColor(BOX.h.repeat(dashes) + rightCorner)
  );
}

module.exports = {
  ESC,
  reverse,
  bold,
  dim,
  yellow,
  fg,
  clearScreen,
  frameHome,
  finalizeFrame,
  BOX,
  buildLabeledBorder,
};
