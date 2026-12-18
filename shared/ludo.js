export const COLORS = [
  { name: "Red", color: "#d94b52", pale: "#fbe4e1" },
  { name: "Green", color: "#169b73", pale: "#dcf4e4" },
  { name: "Yellow", color: "#dca62d", pale: "#fff1bd" },
  { name: "Blue", color: "#3984ca", pale: "#dceffc" },
];

// Clockwise loop, starting at the red yard's exit.
export const TRACK = [
  [6,1],[6,2],[6,3],[6,4],[6,5],[5,6],[4,6],[3,6],[2,6],[1,6],[0,6],[0,7],[0,8],
  [1,8],[2,8],[3,8],[4,8],[5,8],[6,9],[6,10],[6,11],[6,12],[6,13],[6,14],[7,14],[8,14],
  [8,13],[8,12],[8,11],[8,10],[8,9],[9,8],[10,8],[11,8],[12,8],[13,8],[14,8],[14,7],[14,6],
  [13,6],[12,6],[11,6],[10,6],[9,6],[8,5],[8,4],[8,3],[8,2],[8,1],[8,0],[7,0],[6,0],
];
export const SAFE_TRACK = new Set([0,8,13,21,26,34,39,47]);
export const LANES = [
  [[7,1],[7,2],[7,3],[7,4],[7,5],[7,6]],
  [[1,7],[2,7],[3,7],[4,7],[5,7],[6,7]],
  [[7,13],[7,12],[7,11],[7,10],[7,9],[7,8]],
  [[13,7],[12,7],[11,7],[10,7],[9,7],[8,7]],
];
export const YARDS = [[[1.5,1.5],[1.5,3.5],[3.5,1.5],[3.5,3.5]],
  [[1.5,10.5],[1.5,12.5],[3.5,10.5],[3.5,12.5]],
  [[10.5,10.5],[10.5,12.5],[12.5,10.5],[12.5,12.5]],
  [[10.5,1.5],[10.5,3.5],[12.5,1.5],[12.5,3.5]]];
export const FINISH = 56;

export function trackIndex(seat, progress) {
  return progress >= 0 && progress <= 50 ? (seat * 13 + progress) % TRACK.length : null;
}

export function piecePosition(seat, progress, piece) {
  if (progress === -1) return YARDS[seat][piece];
  const index = trackIndex(seat, progress);
  return index === null ? LANES[seat][progress - 51] : TRACK[index];
}

export function destination(progress, die) {
  if (!Number.isInteger(die) || die < 1 || die > 6 || !Number.isInteger(progress) || progress < -1 || progress >= FINISH) return null;
  if (progress === -1) return die === 6 ? 0 : null;
  return progress + die <= FINISH ? progress + die : null;
}

export function legalMoves(pieces, die) {
  return pieces.flatMap((position, index) => destination(position, die) === null ? [] : [index]);
}
