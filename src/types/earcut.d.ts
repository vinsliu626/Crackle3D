// three ships mapbox/earcut (ISC) without type declarations for the file itself.
declare module 'three/src/extras/lib/earcut.js' {
  export default function earcut(data: ArrayLike<number>, holeIndices?: number[], dim?: number): number[];
}
