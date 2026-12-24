// XPBD soft body: small-step (one iteration per substep) solver over a tetrahedral mesh.
// Constraints: tet edge lengths (shear/stretch) + per-tet volume (bulk), both zero at rest and
// rotation invariant (Macklin, Müller, Chentanez 2016; Müller "small steps" 2020),
// shell skin membrane + bending on the surface, finger spheres, grab attachments, table with friction,
// surface self-collision. A per-tet internal rest state gives creep (stress relaxation), recovery
// (slow rebound) and plastic flow.
import type { TetMesh } from '../geometry/tetmesh';
import type { ResolvedFiller } from './materials';
import { closestOnTriangle } from '../geometry/embed';
export { closestOnTriangle };

export const GRAVITY = 40;
/** The mat stiffens with sink depth (doubles every MAT_STIFFEN_DEPTH) and bottoms out at MAT_MAX_SINK. */
const MAT_STIFFEN_DEPTH = 0.015, MAT_MAX_SINK = 0.06;

/** Collision shape of a tool: a fingertip or ball, a roller (or an edge, when thin), a flat plate. */
export const Shape = { Sphere: 0, Capsule: 1, Plate: 2 } as const;

/** Kinematic tool driven by a pointer. Center moves linearly from s to e over a frame. */
export class Contactor {
  active = false;
  /** Sphere: `radius`. Capsule: a segment of half length `half` along the unit axis, with `radius` around it.
   *  Plate: a flat face that pushes along `dir`, `radius` in front of the centre, as wide as `half` all round. */
  shape: number = Shape.Sphere;
  half = 0;
  axX = 1; axY = 0; axZ = 0;
  /** Not drawn as a finger (rollers, plates and blades have their own model). */
  hidden = false;
  sx = 0; sy = 0; sz = 0; ex = 0; ey = 0; ez = 0;
  radius = 0.25;
  /** Tangential coupling per substep, 0..1. */
  friction = 0.6;
  // Per-frame outputs.
  fx = 0; fy = 0; fz = 0; area = 0; touching = false;
  /** Tangential slip of the surface under the contactor, units per second. */
  slip = 0;
  cx = 0; cy = 0; cz = 0;
  /** Approach direction (unit). Faces looking against it are treated one-sided. Zero = two-sided. */
  dirX = 0; dirY = 0; dirZ = 0;
  private slipSum = 0; private slipN = 0;
  beginFrame() { this.fx = this.fy = this.fz = 0; this.area = 0; this.touching = false; this.slipSum = 0; this.slipN = 0; }
  addSlip(v: number) { this.slipSum += v; this.slipN++; }
  endFrame() { this.slip = this.slipN ? this.slipSum / this.slipN : 0; }
  setFrame(sx: number, sy: number, sz: number, ex: number, ey: number, ez: number) {
    this.sx = sx; this.sy = sy; this.sz = sz; this.ex = ex; this.ey = ey; this.ez = ez;
  }
  /** A round fingertip again (after a tool with another shape used this contactor). */
  asSphere(): void { this.shape = Shape.Sphere; this.half = 0; this.hidden = false; }
  /**
   * Distance of a point from the tool's core (centre, axis segment, or the plate's middle plane), to compare with
   * `radius`; Infinity beside a plate. `out` gets the unit direction in which the tool pushes that point.
   */
  dist(x: number, y: number, z: number, out?: Float64Array): number {
    let dx = x - this.cx, dy = y - this.cy, dz = z - this.cz;
    if (this.shape === Shape.Plate) {
      const s = dx * this.dirX + dy * this.dirY + dz * this.dirZ;
      const l2 = dx * dx + dy * dy + dz * dz - s * s;
      if (l2 > this.half * this.half || s < -this.radius) return Infinity;
      if (out) { out[0] = this.dirX; out[1] = this.dirY; out[2] = this.dirZ; }
      return Math.max(0, s);
    }
    if (this.shape === Shape.Capsule) {
      const t = Math.max(-this.half, Math.min(this.half, dx * this.axX + dy * this.axY + dz * this.axZ));
      dx -= this.axX * t; dy -= this.axY * t; dz -= this.axZ * t;
    }
    const d = Math.hypot(dx, dy, dz);
    if (out) { const i = 1 / (d || 1e-6); out[0] = dx * i; out[1] = dy * i; out[2] = dz * i; }
    return d;
  }
}

/** Attaches surface nodes to a moving target (pinch and pull). Nodes tear off when stretched past their stickiness. */
export class Grab {
  active = false;
  nodes: number[] = [];
  ox: number[] = []; oy: number[] = []; oz: number[] = [];
  held: boolean[] = [];
  tx = 0; ty = 0; tz = 0;
  compliance = 2e-5;
  breakDistance = 0.4;
  /** Per node instead of `breakDistance` (a mold: where its neighbours are off already, a node peels sooner). */
  limit?: number[];
  released = 0;
  stretch = 0;
  /** Only holding (a closed mold): not something the player does. */
  still = false;
}

/**
 * A fluid compartment (filling sac, fluid core): its tets hold their *summed* volume at `target` (the fluid they
 * contain) instead of each its own, so the fluid can move between them and carries pressure across the sac.
 * `pressure` is the constraint's force per area (body units), averaged over the substeps of the last step.
 */
export class VolumeGroup {
  tets: Int32Array = new Int32Array(0);
  nodes: Int32Array = new Int32Array(0);
  /** Per tet corner: index into nodes (4 per tet). */
  local: Int32Array = new Int32Array(0);
  grad: Float64Array = new Float64Array(0);
  target = 0;
  /** Compliance per unit volume (1 / bulk modulus). */
  compliance = 0;
  volume = 0;
  pressure = 0;
  on = true;

  setTets(tets: ArrayLike<number>, T: Uint32Array): void {
    this.tets = Int32Array.from(tets);
    const map = new Map<number, number>();
    const local = new Int32Array(this.tets.length * 4);
    for (let k = 0; k < this.tets.length; k++) for (let c = 0; c < 4; c++) {
      const i = T[this.tets[k] * 4 + c];
      let j = map.get(i);
      if (j === undefined) { j = map.size; map.set(i, j); }
      local[k * 4 + c] = j;
    }
    this.nodes = Int32Array.from(map.keys());
    this.local = local;
    this.grad = new Float64Array(this.nodes.length * 3);
  }
}

/** What a cut replaces or reshapes in the body; copied before the first cut so that a reset puts the uncut toy back. */
const UNCUT = ['tets', 'edges', 'eRest', 'e0', 'e00', 'eStrain', 'eMade', 'tetEdges', 'surf', 'surfNodes', 'isSurf', 'skinE', 'skinRest', 'skinW',
  'bendA', 'bendB', 'bendRest', 'bendW', 'edgeMat', 'edgeOn', 'm', 'w', 'nodeMat', 'eK', 'triR', 'clStart', 'clNode', 'clPath', 'clQ', 'clOn',
  'vRest', 'v0', 'v00', 'vMade', 'D00inv', 'rest', 'skinRestX', 'nodeFriction', 'nodeRigid'] as const;
type Uncut = { n: number; a: Record<string, { slice(): unknown }>; made0: { e: Float64Array; v: Float64Array } | null };

export class SoftBody {
  /** Nodes in use; cuts add nodes, up to `nCap` (the length of the per-node arrays). */
  n: number;
  readonly nCap: number;
  readonly nT: number;
  x: Float64Array; xp: Float64Array; v: Float64Array; w: Float64Array; m: Float64Array;
  rest: Float64Array;
  tets: Uint32Array;
  /** Unique tet edges and their rest lengths: current (creeps), reference (plastic), original. */
  edges: Uint32Array; eRest: Float64Array; e0: Float64Array; e00: Float64Array; eStrain: Float32Array;
  tetEdges: Uint32Array;
  /** Tet rest volumes: current (creeps), reference (plastic, bubble loss), original. */
  vRest: Float64Array; v0: Float64Array; v00: Float64Array;
  /** Edge lengths and tet volumes of the settled toy. Creep is driven only by strain beyond this pose. */
  eMade: Float64Array; vMade: Float64Array;
  /** Original rest-shape inverse, used to read a tet's rotation on demand. */
  private D00inv: Float64Array;
  q: Float64Array;
  /** Per-tet deformation magnitude measured in the last viscoelastic update. */
  strain: Float32Array;
  /** Per-tet volume ratio det(F) against the reference rest state. */
  J: Float32Array;
  /** Boundary triangles: the made surface first (`outerTris` of them, always in the same order), then cut faces. */
  surf: Uint32Array;
  outerTris: number;
  surfNodes: Uint32Array;
  isSurf: Uint8Array;
  skinE: Uint32Array; skinRest: Float64Array; skinW: Float32Array;
  /** Skin edges a cut went through (their coupling stays off). */
  skinCut: Uint8Array | null = null;
  /** Facing nodes of a cut (left, right pairs), the direction from left to right, and how far a blade holds them apart. */
  pairs = new Int32Array(0); private pairN = new Float64Array(0); pairGap = new Float32Array(0);
  /** Nodes the holding hand keeps (null = all): after a cut it holds the largest piece and the others are free. */
  held: Uint8Array | null = null;
  private heldMass = 0;
  /** Which separate piece each node belongs to (null = one piece): pieces collide with each other. */
  pieceOf: Int32Array | null = null;
  /** Stiffness left in each tet (punctures weaken the material they went through); null = all intact. */
  weak: Float32Array | null = null;
  private uncut: Uncut | null = null;
  bendA: Int32Array; bendB: Int32Array; bendRest: Float64Array; bendW: Float32Array;
  skinK = 0; bendK = 0;
  /** Gauss-Seidel passes over the coating per substep. One pass caps any constraint at ~m/h^2; a hard
   *  candy shell needs a few more to be much stiffer than the filler. */
  skinIterations = 1;
  /**
   * Coating rigidity: per substep pull (0..1) of each coated surface node toward the rigid fit of its
   * cluster (the node and its 1-ring over intact skin edges). A hard candy shell acts as locally rigid
   * plates; broken skin edges leave the clusters, so cracks become hinges.
   */
  shellRigidity = 0;
  rigidityPasses = 1;
  private rings: number;
  private clStart!: Uint32Array; private clNode!: Uint32Array; private clPath!: Int32Array; private clOn!: Uint8Array;
  private clQ!: Float64Array;
  private skinRestX: Float64Array;
  private goal: Float64Array; private goalW: Float64Array;
  /** Base (first) material; per-tet materials live in mats / tetMat. */
  mat: ResolvedFiller;
  /** Material table and per-tet material index (blends, soft bands, regions, fluid sacs). */
  mats: ResolvedFiller[] = [];
  tetMat: Uint8Array;
  /** Per-edge material (first incident tet) and stiffness k = 2.4 mu (mean over incident tets of differing materials). */
  edgeMat: Uint8Array; private eK: Float64Array;
  /** Per-tet bulk (Lamé lambda) and per-node material (damping). */
  private tLam: Float64Array; nodeMat: Uint8Array;
  /** Tets whose volume follows a fluid content (fluid.ts) instead of the viscoelastic rest state. */
  fluidTet: Uint8Array;
  /** Live tets (a cut removes tets: their constraints stop acting) and live edges (at least one live tet). */
  tetAlive: Uint8Array; edgeOn: Uint8Array;
  /** Per-node coating rigidity (max over the shell layers covering the node). */
  nodeRigid: Float64Array;
  private matDamp: Float64Array = new Float64Array(1);
  totalMass = 0; restVolume = 0;
  floorY = 0;
  contactors: Contactor[] = [];
  grabs: Grab[] = [];
  /** Fluid compartments (see VolumeGroup). */
  groups: VolumeGroup[] = [];
  /** Tets sharing each edge (CSR), built on first use. */
  private edgeTetStart: Int32Array | null = null;
  private edgeTetList: Int32Array | null = null;
  /** Global scale of mat friction; per node coefficients live in nodeFriction (shell or bare filler). */
  tableFriction = 1;
  nodeFriction: Float32Array;
  /** Work mat stiffness per contacting node (force per unit sink at zero sink). */
  matStiffness = 200;
  selfCollision = true;
  /** Holding hand: implicit spring-damper on the horizontal centre of mass, with a dead zone. */
  anchor = { on: false, x: 0, z: 0, omega: 40, zeta: 1, dead: 0, fx: 0, fz: 0 };
  /** Holding hand on orientation: implicit angular spring-damper toward the rest orientation. */
  orient: { on: boolean; omega: number; zeta: number; target: Float64Array | null } = { on: false, omega: 30, zeta: 1, target: null };
  private orientQ = new Float64Array([0, 0, 0, 1]);
  /** Extra external accelerations (unused by default). */
  gravity = GRAVITY;
  /** Optional per-node normal used by contact fallback. */
  private triR: Float64Array;
  private selfR: number;
  private hash = new Map<number, number[]>();
  readonly spacing: number;

  /** `extra`: how many nodes cuts may add. */
  constructor(mesh: TetMesh, mat: ResolvedFiller, extra = 0) {
    this.mat = mat;
    this.spacing = mesh.spacing;
    this.n = mesh.nodes.length / 3;
    this.nCap = this.n + extra;
    this.nT = mesh.tets.length / 4;
    this.tets = mesh.tets;
    this.rest = new Float64Array(this.nCap * 3); this.rest.set(mesh.nodes);
    this.x = new Float64Array(this.nCap * 3); this.x.set(mesh.nodes);
    this.xp = new Float64Array(this.nCap * 3); this.xp.set(mesh.nodes);
    this.v = new Float64Array(this.nCap * 3);
    this.w = new Float64Array(this.nCap);
    this.m = new Float64Array(this.nCap);
    const eset = new Map<number, number>();
    const edges: number[] = [];
    this.tetEdges = new Uint32Array(this.nT * 6);
    for (let t = 0; t < this.nT; t++) {
      PAIRS.forEach(([i, j], k) => {
        const a = this.tets[t * 4 + i], b = this.tets[t * 4 + j];
        const key = Math.min(a, b) * this.n + Math.max(a, b);
        let e = eset.get(key);
        if (e === undefined) { e = edges.length / 2; eset.set(key, e); edges.push(Math.min(a, b), Math.max(a, b)); }
        this.tetEdges[t * 6 + k] = e;
      });
    }
    this.edges = new Uint32Array(edges);
    const nE = edges.length / 2;
    this.eRest = new Float64Array(nE); this.e0 = new Float64Array(nE); this.e00 = new Float64Array(nE); this.eStrain = new Float32Array(nE);
    this.vRest = new Float64Array(this.nT); this.v0 = new Float64Array(this.nT); this.v00 = new Float64Array(this.nT);
    this.eMade = new Float64Array(nE); this.vMade = new Float64Array(this.nT);
    this.D00inv = new Float64Array(this.nT * 9);
    this.q = new Float64Array(this.nT * 4);
    this.strain = new Float32Array(this.nT);
    this.J = new Float32Array(this.nT).fill(1);
    this.surf = mesh.surface;
    this.outerTris = mesh.surface.length / 3;
    const sn = new Set<number>();
    for (const s of mesh.surface) sn.add(s);
    this.surfNodes = new Uint32Array([...sn].sort((a, b) => a - b));
    this.isSurf = new Uint8Array(this.nCap);
    this.nodeFriction = new Float32Array(this.nCap).fill(0.6);
    for (const i of this.surfNodes) this.isSurf[i] = 1;
    this.skinE = mesh.surfaceEdges;
    const ne = this.skinE.length / 2;
    this.skinRest = new Float64Array(ne);
    this.skinW = new Float32Array(ne);
    this.bendA = new Int32Array(ne); this.bendB = new Int32Array(ne);
    this.bendRest = new Float64Array(ne); this.bendW = new Float32Array(ne);
    for (let e = 0; e < ne; e++) {
      this.skinRest[e] = this.dist(this.skinE[e * 2], this.skinE[e * 2 + 1]);
      this.bendA[e] = mesh.edgeOpposite[e * 2]; this.bendB[e] = mesh.edgeOpposite[e * 2 + 1];
      this.bendRest[e] = this.bendB[e] >= 0 ? this.dist(this.bendA[e], this.bendB[e]) : 0;
    }
    this.rings = SHELL_SM.rings;
    this.buildClusters();
    this.skinRestX = new Float64Array(this.nCap * 3); this.skinRestX.set(mesh.nodes);
    this.goal = new Float64Array(this.nCap * 3); this.goalW = new Float64Array(this.nCap);
    this.triR = new Float64Array(this.surf.length / 3);
    this.selfR = mesh.spacing * 0.34;
    this.tetMat = new Uint8Array(this.nT); this.edgeMat = new Uint8Array(nE); this.eK = new Float64Array(nE);
    this.tLam = new Float64Array(this.nT); this.nodeMat = new Uint8Array(this.nCap); this.fluidTet = new Uint8Array(this.nT);
    this.tetAlive = new Uint8Array(this.nT).fill(1); this.edgeOn = new Uint8Array(nE).fill(1);
    this.nodeRigid = new Float64Array(this.nCap);
    this.initRest();
    this.setMaterial(mat);
    let fy = Infinity;
    for (let i = 0; i < this.n; i++) fy = Math.min(fy, this.x[i * 3 + 1]);
    this.floorY = 0;
    // Place the body so its lowest node touches the table.
    for (let i = 0; i < this.n; i++) { this.x[i * 3 + 1] -= fy; this.rest[i * 3 + 1] -= fy; this.xp[i * 3 + 1] -= fy; }
    this.updateTriRadius();
  }

  /**
   * Shape-matching clusters over the surface graph: each surface node and every node within `rings` edges of it,
   * with the edge path that links them (a member drops out when its path is cracked). Edges a cut went through link
   * nothing.
   */
  private buildClusters(): void {
    const RINGS = this.rings, ne = this.skinE.length / 2, cut = this.skinCut;
    {
      const ns = this.surfNodes.length;
      const local = new Int32Array(this.n).fill(-1);
      for (let k = 0; k < ns; k++) local[this.surfNodes[k]] = k;
      const adj: number[][] = Array.from({ length: ns }, () => []);
      for (let e = 0; e < ne; e++) {
        if (cut && cut[e]) continue;
        const a = this.skinE[e * 2], b = this.skinE[e * 2 + 1];
        adj[local[a]].push(local[b], e); adj[local[b]].push(local[a], e);
      }
      const start = new Uint32Array(ns + 1), nodes: number[] = [], paths: number[] = [];
      const seen = new Int32Array(ns).fill(-1);
      for (let k = 0; k < ns; k++) {
        start[k] = nodes.length;
        // BFS with parent edges.
        const q: number[] = [k], depth: number[] = [0], par: number[][] = [[]];
        seen[k] = k;
        for (let h = 0; h < q.length; h++) {
          const u = q[h];
          nodes.push(this.surfNodes[u]);
          for (let j = 0; j < RINGS; j++) paths.push(j < par[h].length ? par[h][j] : -1);
          if (depth[h] >= RINGS) continue;
          for (let j = 0; j < adj[u].length; j += 2) {
            const v = adj[u][j];
            if (seen[v] === k) continue;
            seen[v] = k;
            q.push(v); depth.push(depth[h] + 1); par.push([...par[h], adj[u][j + 1]]);
          }
        }
      }
      start[ns] = nodes.length;
      this.clStart = start; this.clNode = new Uint32Array(nodes); this.clPath = new Int32Array(paths);
      this.clQ = new Float64Array(ns * 4);
      for (let k = 0; k < ns; k++) this.clQ[k * 4 + 3] = 1;
      this.clOn = new Uint8Array(nodes.length);
    }
  }

  // --- Cutting -------------------------------------------------------------------------------------------------

  /**
   * Takes over a mesh whose nodes a cut has split (cut.ts): `tets` with the new node ids, `src[i]` = the node that
   * added node `n + i` was split from, `corners` = the boundary triangles as indices into `tets` (the made surface
   * first, in its old order, then the cut faces), `skinCorners` = per skin edge a, b, c and a, b, d as seen from its
   * two triangles. Rest lengths, creep and plastic history of every tet go on unchanged; only the connection is gone.
   */
  split(tets: Uint32Array, src: ArrayLike<number>, corners: ArrayLike<number>, skinCorners: Int32Array): void {
    this.saveUncut();
    const n0 = this.n, n1 = n0 + src.length;
    if (n1 > this.nCap) throw new Error('split: too many nodes');
    for (let k = 0; k < src.length; k++) {
      const i = n0 + k, s = src[k];
      for (const A of [this.x, this.xp, this.v, this.rest, this.skinRestX]) { A[i * 3] = A[s * 3]; A[i * 3 + 1] = A[s * 3 + 1]; A[i * 3 + 2] = A[s * 3 + 2]; }
      this.nodeFriction[i] = this.nodeFriction[s]; this.nodeRigid[i] = this.nodeRigid[s];
    }
    // Which cluster rotation each surface node had (a fallen half keeps its own).
    const oldQ = new Map<number, number>();
    for (let k = 0; k < this.surfNodes.length; k++) oldQ.set(this.surfNodes[k], k);
    const clQ0 = this.clQ;
    this.n = n1;
    this.tets = tets;
    // Edges: every tet keeps the state of its old edge.
    const old = { te: this.tetEdges, eRest: this.eRest, e0: this.e0, e00: this.e00, s: this.eStrain, made: this.eMade };
    const eset = new Map<number, number>(), edges: number[] = [], from: number[] = [];
    const TE = new Uint32Array(this.nT * 6);
    for (let t = 0; t < this.nT; t++) for (let k = 0; k < 6; k++) {
      const a = tets[t * 4 + PAIRS[k][0]], b = tets[t * 4 + PAIRS[k][1]], lo = Math.min(a, b), hi = Math.max(a, b), key = lo * n1 + hi;
      let e = eset.get(key);
      if (e === undefined) { e = from.length; eset.set(key, e); edges.push(lo, hi); from.push(old.te[t * 6 + k]); }
      TE[t * 6 + k] = e;
    }
    const nE = from.length, take = (A: Float64Array) => { const B = new Float64Array(nE); for (let e = 0; e < nE; e++) B[e] = A[from[e]]; return B; };
    this.edges = new Uint32Array(edges); this.tetEdges = TE;
    this.eRest = take(old.eRest); this.e0 = take(old.e0); this.e00 = take(old.e00); this.eMade = take(old.made);
    this.eStrain = new Float32Array(nE); for (let e = 0; e < nE; e++) this.eStrain[e] = old.s[from[e]];
    this.edgeOn = new Uint8Array(nE).fill(1); this.edgeMat = new Uint8Array(nE); this.eK = new Float64Array(nE);
    this.edgeTetStart = this.edgeTetList = null;
    this.refreshStiffness();
    // Surface: the made surface with its new node ids, then the cut faces.
    this.surf = new Uint32Array(corners.length);
    for (let i = 0; i < corners.length; i++) this.surf[i] = tets[corners[i]];
    const sn = new Set<number>(this.surf);
    this.surfNodes = new Uint32Array([...sn].sort((a, b) => a - b));
    this.isSurf = new Uint8Array(this.nCap);
    for (const i of this.surfNodes) this.isSurf[i] = 1;
    // Skin edges: an edge whose two triangles no longer share it was cut.
    const ne = this.skinE.length / 2, SE = new Uint32Array(ne * 2), A = new Int32Array(ne), B = new Int32Array(ne), cut = new Uint8Array(ne);
    for (let e = 0; e < ne; e++) {
      const q = e * 6, a = tets[skinCorners[q]], b = tets[skinCorners[q + 1]];
      cut[e] = a !== tets[skinCorners[q + 3]] || b !== tets[skinCorners[q + 4]] ? 1 : 0;
      SE[e * 2] = a; SE[e * 2 + 1] = b;
      A[e] = tets[skinCorners[q + 2]]; B[e] = cut[e] ? -1 : tets[skinCorners[q + 5]];
      if (cut[e]) this.skinW[e] = this.bendW[e] = 0;
    }
    this.skinE = SE; this.bendA = A; this.bendB = B; this.skinCut = cut;
    this.buildClusters();
    for (let k = 0; k < this.surfNodes.length; k++) {
      const i = this.surfNodes[k], o = oldQ.get(i >= n0 ? src[i - n0] : i);
      if (o !== undefined) for (let j = 0; j < 4; j++) this.clQ[k * 4 + j] = clQ0[o * 4 + j];
    }
    this.triR = new Float64Array(this.surf.length / 3);
    this.updateTriRadius();
  }

  private saveUncut(): void {
    if (this.uncut) return;
    const a: Uncut['a'] = {}, self = this as unknown as Uncut['a'];
    for (const k of UNCUT) a[k] = self[k].slice() as { slice(): unknown };
    this.uncut = { n: this.n, a, made0: this.made0 };
  }

  /** Puts the uncut mesh back (positions and history are restored by restore()). */
  unsplit(): void {
    this.orient.target = null;
    if (this.weak) { this.weak = null; if (!this.uncut) this.refreshStiffness(); }
    const u = this.uncut;
    if (!u) return;
    this.uncut = null;
    this.n = u.n;
    Object.assign(this, u.a);
    this.made0 = u.made0;
    this.totalMass = 0;
    for (let i = 0; i < this.n; i++) this.totalMass += this.m[i];
    this.edgeTetStart = this.edgeTetList = null;
    this.skinCut = null; this.held = null; this.heldMass = 0; this.pieceOf = null;
    this.pairs = new Int32Array(0); this.pairN = new Float64Array(0); this.pairGap = new Float32Array(0);
  }

  /**
   * Moves nodes within the material (a cut lines the nodes along it up with the blade): `R0` / `R1` are the made
   * positions before and after. Every element keeps its strain and history; its rest shape is re-measured.
   */
  relocate(nodes: ArrayLike<number>, R0: Float64Array, R1: Float64Array): void {
    this.saveUncut();
    const moved = new Uint8Array(this.nCap), T = this.tets, x = this.x, D = TMP9a, G = TMP9b;
    for (let k = 0; k < nodes.length; k++) moved[nodes[k]] = 1;
    // Deformation gradient at each moved node (mean of its tets), so that it moves with the material around it.
    const Fs = new Map<number, Float64Array>();
    const touched: number[] = [];
    for (let t = 0; t < this.nT; t++) {
      const a = T[t * 4], b = T[t * 4 + 1], c = T[t * 4 + 2], d = T[t * 4 + 3];
      if (!moved[a] && !moved[b] && !moved[c] && !moved[d]) continue;
      touched.push(t);
      const i0 = a * 3, i1 = b * 3, i2 = c * 3, i3 = d * 3;
      for (let r = 0; r < 3; r++) { D[r * 3] = x[i1 + r] - x[i0 + r]; D[r * 3 + 1] = x[i2 + r] - x[i0 + r]; D[r * 3 + 2] = x[i3 + r] - x[i0 + r]; }
      mul3(D, 0, this.D00inv, t * 9, G, 0);
      for (const i of [a, b, c, d]) if (moved[i]) {
        let f = Fs.get(i);
        if (!f) { f = new Float64Array(10); Fs.set(i, f); }
        for (let j = 0; j < 9; j++) f[j] += G[j];
        f[9]++;
      }
    }
    for (const [i, f] of Fs) {
      const o = i * 3, dx = R1[o] - R0[o], dy = R1[o + 1] - R0[o + 1], dz = R1[o + 2] - R0[o + 2], k = 1 / f[9];
      const mx = (f[0] * dx + f[1] * dy + f[2] * dz) * k, my = (f[3] * dx + f[4] * dy + f[5] * dz) * k, mz = (f[6] * dx + f[7] * dy + f[8] * dz) * k;
      x[o] += mx; x[o + 1] += my; x[o + 2] += mz;
      this.xp[o] += mx; this.xp[o + 1] += my; this.xp[o + 2] += mz;
      this.rest[o] += dx; this.rest[o + 1] += dy; this.rest[o + 2] += dz;
      this.skinRestX[o] += dx; this.skinRestX[o + 1] += dy; this.skinRestX[o + 2] += dz;
    }
    const len = (R: Float64Array, a: number, b: number) => Math.hypot(R[a * 3] - R[b * 3], R[a * 3 + 1] - R[b * 3 + 1], R[a * 3 + 2] - R[b * 3 + 2]);
    const E = this.edges;
    for (let e = 0; e < E.length / 2; e++) {
      const a = E[e * 2], b = E[e * 2 + 1];
      if (!moved[a] && !moved[b]) continue;
      const k = len(R1, a, b) / (len(R0, a, b) || 1);
      this.eRest[e] *= k; this.e0[e] *= k; this.e00[e] *= k; this.eMade[e] *= k;
    }
    for (const t of touched) {
      const i0 = T[t * 4] * 3, i1 = T[t * 4 + 1] * 3, i2 = T[t * 4 + 2] * 3, i3 = T[t * 4 + 3] * 3;
      for (let r = 0; r < 3; r++) { D[r * 3] = R0[i1 + r] - R0[i0 + r]; D[r * 3 + 1] = R0[i2 + r] - R0[i0 + r]; D[r * 3 + 2] = R0[i3 + r] - R0[i0 + r]; }
      const v = det3(D, 0);
      for (let r = 0; r < 3; r++) { D[r * 3] = R1[i1 + r] - R1[i0 + r]; D[r * 3 + 1] = R1[i2 + r] - R1[i0 + r]; D[r * 3 + 2] = R1[i3 + r] - R1[i0 + r]; }
      const k = inv3(D, 0, this.D00inv, t * 9) / v;
      this.vRest[t] *= k; this.v0[t] *= k; this.v00[t] *= k; this.vMade[t] *= k;
    }
    const SE = this.skinE;
    for (let e = 0; e < SE.length / 2; e++) {
      const a = SE[e * 2], b = SE[e * 2 + 1], c = this.bendA[e], d = this.bendB[e];
      if (moved[a] || moved[b]) this.skinRest[e] *= len(R1, a, b) / (len(R0, a, b) || 1);
      if (d >= 0 && (moved[c] || moved[d])) this.bendRest[e] *= len(R1, c, d) / (len(R0, c, d) || 1);
    }
  }

  /** The material in these tets is torn up: it keeps only `keep` (0..1) of its stiffness. */
  weaken(tets: ArrayLike<number>, keep: number): void {
    if (!this.weak) this.weak = new Float32Array(this.nT).fill(1);
    for (let k = 0; k < tets.length; k++) this.weak[tets[k]] = Math.min(this.weak[tets[k]], keep);
    this.refreshStiffness();
  }

  /** Edge stiffness, node materials and node masses from the per-tet materials (after the mesh was split). */
  private refreshStiffness(): void {
    const mats = this.mats, TM = this.tetMat, nE = this.edges.length / 2;
    const first = new Int16Array(nE).fill(-1), mixed = new Uint8Array(nE), sum = new Float64Array(nE), cnt = new Uint8Array(nE);
    this.m.fill(0);
    for (let t = 0; t < this.nT; t++) {
      const mi = TM[t], mm = Math.abs(this.v00[t]) * mats[mi].density / 4;
      for (let k = 0; k < 6; k++) {
        const e = this.tetEdges[t * 6 + k];
        if (first[e] < 0) first[e] = mi; else if (first[e] !== mi) mixed[e] = 1;
        const wk = this.weak ? this.weak[t] : 1;
        if (wk < 1) mixed[e] = 1;
        sum[e] += mats[mi].mu * wk; cnt[e]++;
      }
      for (let k = 0; k < 4; k++) { const i = this.tets[t * 4 + k]; this.nodeMat[i] = mi; this.m[i] += mm; }
    }
    for (let e = 0; e < nE; e++) { const mi = Math.max(0, first[e]); this.edgeMat[e] = mi; this.eK[e] = 2.4 * (mixed[e] ? sum[e] / cnt[e] : mats[mi].mu); }
    let total = 0;
    for (let i = 0; i < this.n; i++) { total += this.m[i]; this.w[i] = this.m[i] > 0 ? 1 / this.m[i] : 0; }
    this.totalMass = total;
  }

  /** Facing node pairs of all cuts (left, right). */
  setPairs(p: Int32Array<ArrayBuffer>): void {
    const gap = new Float32Array(p.length / 2);
    gap.set(this.pairGap.subarray(0, gap.length));
    this.pairs = p; this.pairGap = gap; this.pairN = new Float64Array(gap.length * 3);
  }

  /** The holding hand keeps only these nodes; `asIs` = the way they lie now (else upright, as made). */
  setHeld(held: Uint8Array | null, asIs = false): void {
    this.held = held; this.heldMass = 0;
    if (held) for (let i = 0; i < this.n; i++) if (held[i]) this.heldMass += this.m[i];
    if (asIs && held) {
      this.deformationOf(held);
      this.orientQ.set(this.bodyQ);
      this.orient.target = new Float64Array(this.bodyQ);
    }
  }

  /** Direction across the cut at every facing pair, from the cut faces' current normals. */
  private pairNormals(): void {
    const S = this.surf, x = this.x, N = PAIR_N.length >= this.n * 3 ? PAIR_N : (PAIR_N = new Float64Array(this.nCap * 3));
    N.fill(0);
    for (let t = this.outerTris * 3; t < S.length; t += 3) {
      const a = S[t] * 3, b = S[t + 1] * 3, c = S[t + 2] * 3;
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2], vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const i of [a, b, c]) { N[i] += nx; N[i + 1] += ny; N[i + 2] += nz; }
    }
    const P = this.pairs, O = this.pairN;
    for (let k = 0; k < P.length / 2; k++) {
      const a = P[k * 2] * 3, b = P[k * 2 + 1] * 3;
      const nx = N[a] - N[b], ny = N[a + 1] - N[b + 1], nz = N[a + 2] - N[b + 2], l = Math.hypot(nx, ny, nz);
      O[k * 3] = l > 1e-9 ? nx / l : 0; O[k * 3 + 1] = l > 1e-9 ? ny / l : 0; O[k * 3 + 2] = l > 1e-9 ? nz / l : 0;
    }
  }

  /** The two faces of a cut do not pass through each other, and a blade between them holds them apart. */
  private solvePairs(): void {
    const x = this.x, w = this.w, P = this.pairs, N = this.pairN, G = this.pairGap, lim = this.spacing * 0.6, lim2 = lim * lim;
    for (let k = 0; k < G.length; k++) {
      const a = P[k * 2], b = P[k * 2 + 1], ia = a * 3, ib = b * 3, nx = N[k * 3], ny = N[k * 3 + 1], nz = N[k * 3 + 2];
      const dx = x[ib] - x[ia], dy = x[ib + 1] - x[ia + 1], dz = x[ib + 2] - x[ia + 2], s = dx * nx + dy * ny + dz * nz;
      if (s >= G[k] || s < -lim || dx * dx + dy * dy + dz * dz - s * s > lim2) continue;
      const q = (G[k] - s) / (w[a] + w[b] || 1);
      x[ia] -= nx * q * w[a]; x[ia + 1] -= ny * q * w[a]; x[ia + 2] -= nz * q * w[a];
      x[ib] += nx * q * w[b]; x[ib + 1] += ny * q * w[b]; x[ib + 2] += nz * q * w[b];
    }
  }

  private dist(a: number, b: number): number {
    const x = this.x;
    return Math.hypot(x[a * 3] - x[b * 3], x[a * 3 + 1] - x[b * 3 + 1], x[a * 3 + 2] - x[b * 3 + 2]);
  }

  private initRest(): void {
    const x = this.x;
    let vtot = 0;
    for (let e = 0; e < this.edges.length / 2; e++) {
      const l = this.dist(this.edges[e * 2], this.edges[e * 2 + 1]);
      this.eRest[e] = this.e0[e] = this.e00[e] = this.eMade[e] = l;
    }
    const D = TMP9a;
    for (let t = 0; t < this.nT; t++) {
      const i0 = this.tets[t * 4] * 3, i1 = this.tets[t * 4 + 1] * 3, i2 = this.tets[t * 4 + 2] * 3, i3 = this.tets[t * 4 + 3] * 3;
      for (let r = 0; r < 3; r++) { D[r * 3] = x[i1 + r] - x[i0 + r]; D[r * 3 + 1] = x[i2 + r] - x[i0 + r]; D[r * 3 + 2] = x[i3 + r] - x[i0 + r]; }
      const det = inv3(D, 0, this.D00inv, t * 9);
      this.vRest[t] = this.v0[t] = this.v00[t] = this.vMade[t] = det / 6;
      vtot += det / 6;
      this.q[t * 4 + 3] = 1;
    }
    this.restVolume = vtot;
  }

  /** One material for the whole body. */
  setMaterial(mat: ResolvedFiller): void {
    this.tetMat.fill(0);
    this.setMaterials([mat], this.tetMat);
  }

  /**
   * Per-tet materials. With a single material every per-element parameter equals the old global one exactly, so a
   * single-material toy steps bit for bit as before.
   */
  setMaterials(mats: ResolvedFiller[], tetMat: Uint8Array): void {
    const mat = mats[0];
    this.mat = mat;
    this.mats = mats;
    if (tetMat !== this.tetMat) this.tetMat.set(tetMat);
    const TM = this.tetMat;
    this.matDamp = new Float64Array(mats.length);
    const nE = this.edges.length / 2;
    const first = new Int16Array(nE).fill(-1), mixed = new Uint8Array(nE), sum = new Float64Array(nE), cnt = new Uint8Array(nE);
    for (let t = 0; t < this.nT; t++) {
      const mi = TM[t];
      this.tLam[t] = mats[mi].lambda;
      this.fluidTet[t] = mats[mi].fluid ? 1 : 0;
      for (let k = 0; k < 6; k++) {
        const e = this.tetEdges[t * 6 + k];
        if (first[e] < 0) first[e] = mi; else if (first[e] !== mi) mixed[e] = 1;
        sum[e] += mats[mi].mu; cnt[e]++;
      }
      for (let k = 0; k < 4; k++) this.nodeMat[this.tets[t * 4 + k]] = mi;
    }
    for (let e = 0; e < nE; e++) {
      const mi = first[e] < 0 ? 0 : first[e];
      this.edgeMat[e] = mi;
      // Edge springs carry shear and stretch: k = c * mu * L, so the lattice behaves like a continuum of modulus ~mu.
      this.eK[e] = 2.4 * (mixed[e] ? sum[e] / cnt[e] : mats[mi].mu);
    }
    this.m.fill(0);
    let total = 0;
    for (let t = 0; t < this.nT; t++) {
      const mm = Math.abs(this.v00[t]) * mats[TM[t]].density / 4;
      for (let k = 0; k < 4; k++) this.m[this.tets[t * 4 + k]] += mm;
      total += mm * 4;
    }
    this.totalMass = total;
    for (let i = 0; i < this.n; i++) this.w[i] = this.m[i] > 0 ? 1 / this.m[i] : 0;
  }

  /** Captures the current shape as the skin rest state (the coating hardens on the settled toy). */
  captureSkinRest(): void {
    const E = this.skinE;
    this.skinRestX.set(this.x);
    for (let k = 0; k < this.clQ.length; k += 4) { this.clQ[k] = this.clQ[k + 1] = this.clQ[k + 2] = 0; this.clQ[k + 3] = 1; }
    for (let e = 0; e < E.length / 2; e++) {
      this.skinRest[e] = this.dist(E[e * 2], E[e * 2 + 1]);
      this.bendRest[e] = this.bendB[e] >= 0 ? this.dist(this.bendA[e], this.bendB[e]) : 0;
    }
  }

  private made0: { e: Float64Array; v: Float64Array } | null = null;

  /** Records the settled pose: its self-weight strain stays elastic and never creeps. */
  captureMade(): void {
    const x = this.x, E = this.edges, T = this.tets;
    for (let e = 0; e < E.length / 2; e++) this.eMade[e] = this.dist(E[e * 2], E[e * 2 + 1]);
    for (let t = 0; t < this.nT; t++) {
      const i0 = T[t * 4] * 3, i1 = T[t * 4 + 1] * 3, i2 = T[t * 4 + 2] * 3, i3 = T[t * 4 + 3] * 3;
      const e1x = x[i1] - x[i0], e1y = x[i1 + 1] - x[i0 + 1], e1z = x[i1 + 2] - x[i0 + 2];
      const e2x = x[i2] - x[i0], e2y = x[i2 + 1] - x[i0 + 1], e2z = x[i2 + 2] - x[i0 + 2];
      const e3x = x[i3] - x[i0], e3y = x[i3 + 1] - x[i0 + 1], e3z = x[i3 + 2] - x[i0 + 2];
      this.vMade[t] = (e1x * (e2y * e3z - e2z * e3y) - e1y * (e2x * e3z - e2z * e3x) + e1z * (e2x * e3y - e2y * e3x)) / 6;
    }
    this.made0 = { e: this.eMade.slice(), v: this.vMade.slice() };
  }

  /** Snapshot of positions (the made, settled toy). */
  snapshot(): Float64Array { return new Float64Array(this.x); }

  /** Restores a snapshot and clears all viscoelastic and plastic history. */
  restore(snap: Float64Array): void {
    this.x.set(snap); this.xp.set(snap); this.v.fill(0);
    this.eRest.set(this.e00); this.e0.set(this.e00); this.vRest.set(this.v00); this.v0.set(this.v00);
    // Plastic flow moved the made pose along with it: back to the pose recorded when the toy was made.
    if (this.made0 && this.made0.e.length === this.eMade.length) { this.eMade.set(this.made0.e); this.vMade.set(this.made0.v); }
    this.eStrain.fill(0); this.strain.fill(0); this.J.fill(1);
    for (let t = 0; t < this.nT; t++) { this.q[t * 4] = this.q[t * 4 + 1] = this.q[t * 4 + 2] = 0; this.q[t * 4 + 3] = 1; }
    this.updateTriRadius();
  }

  /** Shell coupling stiffness. k is membrane stiffness E*t, b the bending stiffness scale. */
  setSkin(k: number, b: number, rigidity = 0): void { this.skinK = k; this.bendK = b; this.shellRigidity = rigidity; this.nodeRigid.fill(rigidity); }

  private updateTriRadius(): void {
    const s = this.surf, x = this.x;
    for (let t = 0; t < s.length / 3; t++) {
      const a = s[t * 3] * 3, b = s[t * 3 + 1] * 3, c = s[t * 3 + 2] * 3;
      const cx = (x[a] + x[b] + x[c]) / 3, cy = (x[a + 1] + x[b + 1] + x[c + 1]) / 3, cz = (x[a + 2] + x[b + 2] + x[c + 2]) / 3;
      let r = 0;
      for (const i of [a, b, c]) r = Math.max(r, Math.hypot(x[i] - cx, x[i + 1] - cy, x[i + 2] - cz));
      this.triR[t] = r;
    }
  }

  /** Advance one frame of duration dt with `sub` substeps. */
  step(dt: number, sub: number): void {
    const h = dt / sub;
    for (const c of this.contactors) c.beginFrame();
    this.anchor.fx = this.anchor.fz = 0;
    if (this.pairs.length) this.pairNormals();
    for (let s = 0; s < sub; s++) {
      const a0 = s / sub, a1 = (s + 1) / sub;
      this.predict(h);
      this.solveTets(h);
      for (const g of this.groups) if (g.on) this.solveGroup(g, h, s === 0, 1 / sub);
      if (this.skinK > 0) for (let it = 0; it < this.skinIterations; it++) this.solveSkin(h);
      if (this.shellRigidity > 0) for (let it = 0; it < this.rigidityPasses; it++) this.solveShellRigidity();
      for (const c of this.contactors) if (c.active) { if (c.shape === Shape.Plate) this.solvePlate(c, a0, a1); else this.solveContactor(c, h, a0, a1, sub); }
      for (const g of this.grabs) if (g.active) this.solveGrab(g, h);
      if (this.pairs.length) this.solvePairs();
      this.solveTable(h);
      if (this.anchor.on) this.solveAnchor(h);
      if (this.orient.on) this.solveOrient(h);
      this.updateVelocity(h);
    }
    this.anchor.fx /= sub; this.anchor.fz /= sub;
    for (const c of this.contactors) {
      c.endFrame();
      const k = 1 / (sub * h * h);
      c.fx *= k; c.fy *= k; c.fz *= k;
    }
    if (this.selfCollision) this.selfCollide();
    this.viscoelastic(dt);
    this.updateTriRadius();
  }

  private predict(h: number): void {
    const x = this.x, xp = this.xp, v = this.v;
    const md = this.matDamp, nm = this.nodeMat;
    for (let k = 0; k < md.length; k++) md[k] = Math.exp(-this.mats[k].damping * h);
    const gh = this.gravity * h;
    for (let i = 0; i < this.n; i++) {
      const o = i * 3;
      const damp = md[nm[i]];
      v[o] *= damp; v[o + 1] = (v[o + 1] - gh) * damp; v[o + 2] *= damp;
      xp[o] = x[o]; xp[o + 1] = x[o + 1]; xp[o + 2] = x[o + 2];
      x[o] += v[o] * h; x[o + 1] += v[o + 1] * h; x[o + 2] += v[o + 2] * h;
    }
  }

  private updateVelocity(h: number): void {
    const x = this.x, xp = this.xp, v = this.v, inv = 1 / h;
    // Velocity clamp protects against rare constraint explosions without hiding normal motion.
    const vmax = 60;
    for (let i = 0; i < this.n * 3; i++) {
      let vi = (x[i] - xp[i]) * inv;
      if (vi > vmax) vi = vmax; else if (vi < -vmax) vi = -vmax;
      if (vi !== vi) { vi = 0; x[i] = xp[i]; }
      v[i] = vi;
    }
  }

  // Fixed Gauss-Seidel order: alternating the sweep direction per substep converges to two slightly
  // different states and leaves a resting toy buzzing between them.
  private solveTets(h: number): void {
    const x = this.x, w = this.w, E = this.edges, T = this.tets;
    const ih2 = 1 / (h * h);
    const kEe = this.eK, on = this.edgeOn;
    const nE = E.length / 2;
    for (let e = 0; e < nE; e++) {
      if (!on[e]) continue;
      const kE = kEe[e];
      const a = E[e * 2], b = E[e * 2 + 1];
      const ia = a * 3, ib = b * 3;
      const dx = x[ib] - x[ia], dy = x[ib + 1] - x[ia + 1], dz = x[ib + 2] - x[ia + 2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-9) continue;
      const alpha = 1 / (kE * this.e00[e]);
      const C = len - this.eRest[e];
      const dl = -C / (w[a] + w[b] + alpha * ih2);
      const s = dl / len;
      x[ia] -= w[a] * dx * s; x[ia + 1] -= w[a] * dy * s; x[ia + 2] -= w[a] * dz * s;
      x[ib] += w[b] * dx * s; x[ib + 1] += w[b] * dy * s; x[ib + 2] += w[b] * dz * s;
    }
    const tLam = this.tLam, alive = this.tetAlive;
    const nT = this.nT;
    for (let t = 0; t < nT; t++) {
      if (!alive[t]) continue;
      const lam = tLam[t];
      const i0 = T[t * 4] * 3, i1 = T[t * 4 + 1] * 3, i2 = T[t * 4 + 2] * 3, i3 = T[t * 4 + 3] * 3;
      const w0 = w[i0 / 3], w1 = w[i1 / 3], w2 = w[i2 / 3], w3 = w[i3 / 3];
      const e1x = x[i1] - x[i0], e1y = x[i1 + 1] - x[i0 + 1], e1z = x[i1 + 2] - x[i0 + 2];
      const e2x = x[i2] - x[i0], e2y = x[i2 + 1] - x[i0 + 1], e2z = x[i2 + 2] - x[i0 + 2];
      const e3x = x[i3] - x[i0], e3y = x[i3 + 1] - x[i0 + 1], e3z = x[i3 + 2] - x[i0 + 2];
      // Gradients of V = e1 . (e2 x e3) / 6
      const g1x = (e2y * e3z - e2z * e3y) / 6, g1y = (e2z * e3x - e2x * e3z) / 6, g1z = (e2x * e3y - e2y * e3x) / 6;
      const g2x = (e3y * e1z - e3z * e1y) / 6, g2y = (e3z * e1x - e3x * e1z) / 6, g2z = (e3x * e1y - e3y * e1x) / 6;
      const g3x = (e1y * e2z - e1z * e2y) / 6, g3y = (e1z * e2x - e1x * e2z) / 6, g3z = (e1x * e2y - e1y * e2x) / 6;
      const g0x = -g1x - g2x - g3x, g0y = -g1y - g2y - g3y, g0z = -g1z - g2z - g3z;
      const V = e1x * g1x + e1y * g1y + e1z * g1z;
      const v0 = this.vRest[t];
      let C = V - v0;
      // Anti-inversion: a nearly flat or inverted tet is pushed back hard regardless of compressibility.
      let alpha = this.v00[t] / lam;
      if (V < 0.15 * v0) { C = V - 0.15 * v0; alpha = 0; }
      const wsum = w0 * (g0x * g0x + g0y * g0y + g0z * g0z) + w1 * (g1x * g1x + g1y * g1y + g1z * g1z)
        + w2 * (g2x * g2x + g2y * g2y + g2z * g2z) + w3 * (g3x * g3x + g3y * g3y + g3z * g3z);
      const denom = wsum + alpha * ih2;
      if (denom < 1e-14) continue;
      const dl = -C / denom;
      x[i0] += w0 * g0x * dl; x[i0 + 1] += w0 * g0y * dl; x[i0 + 2] += w0 * g0z * dl;
      x[i1] += w1 * g1x * dl; x[i1 + 1] += w1 * g1y * dl; x[i1 + 2] += w1 * g1z * dl;
      x[i2] += w2 * g2x * dl; x[i2 + 1] += w2 * g2y * dl; x[i2 + 2] += w2 * g2z * dl;
      x[i3] += w3 * g3x * dl; x[i3 + 1] += w3 * g3y * dl; x[i3 + 2] += w3 * g3z * dl;
    }
  }

  /** One XPBD pass of a compartment's summed-volume constraint. */
  private solveGroup(g: VolumeGroup, h: number, first: boolean, share: number): void {
    const x = this.x, w = this.w, T = this.tets, G = g.grad, L = g.local, N = g.nodes;
    G.fill(0);
    let V = 0;
    for (let k = 0; k < g.tets.length; k++) {
      const t = g.tets[k];
      if (!this.tetAlive[t]) continue;
      const i0 = T[t * 4] * 3, i1 = T[t * 4 + 1] * 3, i2 = T[t * 4 + 2] * 3, i3 = T[t * 4 + 3] * 3;
      const e1x = x[i1] - x[i0], e1y = x[i1 + 1] - x[i0 + 1], e1z = x[i1 + 2] - x[i0 + 2];
      const e2x = x[i2] - x[i0], e2y = x[i2 + 1] - x[i0 + 1], e2z = x[i2 + 2] - x[i0 + 2];
      const e3x = x[i3] - x[i0], e3y = x[i3 + 1] - x[i0 + 1], e3z = x[i3 + 2] - x[i0 + 2];
      const g1x = (e2y * e3z - e2z * e3y) / 6, g1y = (e2z * e3x - e2x * e3z) / 6, g1z = (e2x * e3y - e2y * e3x) / 6;
      const g2x = (e3y * e1z - e3z * e1y) / 6, g2y = (e3z * e1x - e3x * e1z) / 6, g2z = (e3x * e1y - e3y * e1x) / 6;
      const g3x = (e1y * e2z - e1z * e2y) / 6, g3y = (e1z * e2x - e1x * e2z) / 6, g3z = (e1x * e2y - e1y * e2x) / 6;
      V += e1x * g1x + e1y * g1y + e1z * g1z;
      const l0 = L[k * 4] * 3, l1 = L[k * 4 + 1] * 3, l2 = L[k * 4 + 2] * 3, l3 = L[k * 4 + 3] * 3;
      G[l0] -= g1x + g2x + g3x; G[l0 + 1] -= g1y + g2y + g3y; G[l0 + 2] -= g1z + g2z + g3z;
      G[l1] += g1x; G[l1 + 1] += g1y; G[l1 + 2] += g1z;
      G[l2] += g2x; G[l2 + 1] += g2y; G[l2 + 2] += g2z;
      G[l3] += g3x; G[l3 + 1] += g3y; G[l3 + 2] += g3z;
    }
    let wsum = 0;
    for (let j = 0; j < N.length; j++) { const wi = w[N[j]]; wsum += wi * (G[j * 3] * G[j * 3] + G[j * 3 + 1] * G[j * 3 + 1] + G[j * 3 + 2] * G[j * 3 + 2]); }
    const alpha = g.compliance * Math.max(1e-9, g.target);
    const denom = wsum + alpha / (h * h);
    if (first) g.pressure = 0;
    g.volume = V;
    if (denom < 1e-14) return;
    const dl = -(V - g.target) / denom;
    for (let j = 0; j < N.length; j++) {
      const i = N[j] * 3, wi = w[N[j]];
      x[i] += wi * G[j * 3] * dl; x[i + 1] += wi * G[j * 3 + 1] * dl; x[i + 2] += wi * G[j * 3 + 2] * dl;
    }
    g.pressure += (dl / (h * h)) * share;
  }

  /**
   * Changes one tet's material in place (a sac tearing through the core: the torn tet now holds fluid). Its own
   * volume stiffness, fluid flag and the stiffness of its six edges (mean over the tets sharing each edge) follow.
   * `lambda` overrides the material's bulk (fluid tets in a compartment are nearly free in volume).
   */
  setTetMaterial(t: number, mi: number, lambda?: number): void {
    const mats = this.mats;
    this.tetMat[t] = mi;
    this.tLam[t] = lambda ?? mats[mi].lambda;
    this.fluidTet[t] = mats[mi].fluid ? 1 : 0;
    if (!this.edgeTetStart) this.buildEdgeTets();
    const S = this.edgeTetStart!, Lst = this.edgeTetList!;
    for (let k = 0; k < 6; k++) {
      const e = this.tetEdges[t * 6 + k];
      let sum = 0, cnt = 0, mixed = false, m0 = -1;
      for (let q = S[e]; q < S[e + 1]; q++) {
        const u = Lst[q], mu = this.tetMat[u], wk = this.weak ? this.weak[u] : 1;
        if (m0 < 0) m0 = mu; else if (m0 !== mu) mixed = true;
        if (wk < 1) mixed = true;
        sum += mats[mu].mu * wk; cnt++;
      }
      this.edgeMat[e] = Math.max(0, m0);
      this.eK[e] = 2.4 * (mixed ? sum / cnt : mats[Math.max(0, m0)].mu);
    }
  }

  /** Sets a tet's own volume stiffness (fluid tets of a compartment get a small one). */
  setTetLambda(t: number, lambda: number): void { this.tLam[t] = lambda; }

  private buildEdgeTets(): void {
    const nE = this.edges.length / 2, cnt = new Int32Array(nE + 1);
    for (let k = 0; k < this.tetEdges.length; k++) cnt[this.tetEdges[k] + 1]++;
    for (let e = 0; e < nE; e++) cnt[e + 1] += cnt[e];
    const list = new Int32Array(this.tetEdges.length), fill = cnt.slice();
    for (let t = 0; t < this.nT; t++) for (let k = 0; k < 6; k++) { const e = this.tetEdges[t * 6 + k]; list[fill[e]++] = t; }
    this.edgeTetStart = cnt; this.edgeTetList = list;
  }

  private solveSkin(h: number): void {
    const x = this.x, w = this.w, E = this.skinE;
    const ih2 = 1 / (h * h);
    const ne = E.length / 2;
    for (let e = 0; e < ne; e++) {
      const sw = this.skinW[e];
      if (sw <= 0) continue;
      const a = E[e * 2], b = E[e * 2 + 1];
      const ia = a * 3, ib = b * 3;
      let dx = x[ib] - x[ia], dy = x[ib + 1] - x[ia + 1], dz = x[ib + 2] - x[ia + 2];
      let len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len > 1e-9) {
        const alpha = 1 / (this.skinK * sw);
        const C = len - this.skinRest[e];
        const dl = -C / (w[a] + w[b] + alpha * ih2);
        const s = dl / len;
        x[ia] -= w[a] * dx * s; x[ia + 1] -= w[a] * dy * s; x[ia + 2] -= w[a] * dz * s;
        x[ib] += w[b] * dx * s; x[ib + 1] += w[b] * dy * s; x[ib + 2] += w[b] * dz * s;
      }
      // Bending: distance between the two opposite vertices across this edge.
      const bw = this.bendW[e];
      const c = this.bendA[e], d = this.bendB[e];
      if (bw <= 0 || d < 0 || this.bendK <= 0) continue;
      const ic = c * 3, id = d * 3;
      dx = x[id] - x[ic]; dy = x[id + 1] - x[ic + 1]; dz = x[id + 2] - x[ic + 2];
      len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-9) continue;
      const alpha = 1 / (this.bendK * bw);
      const C = len - this.bendRest[e];
      const dl = -C / (w[c] + w[d] + alpha * ih2);
      const s = dl / len;
      x[ic] -= w[c] * dx * s; x[ic + 1] -= w[c] * dy * s; x[ic + 2] -= w[c] * dz * s;
      x[id] += w[d] * dx * s; x[id + 1] += w[d] * dy * s; x[id + 2] += w[d] * dz * s;
    }
  }

  /** Clustered shape matching of the coated surface (see shellRigidity). */
  private solveShellRigidity(): void {
    const x = this.x, m = this.m, r = this.skinRestX, sw = this.skinW;
    const S = this.clStart, N = this.clNode, P = this.clPath, on = this.clOn, goal = this.goal, gw = this.goalW;
    const sn = this.surfNodes, A = SM_A, R = SM_R, RINGS = this.rings;
    for (let k = 0; k < sn.length; k++) { const i = sn[k]; gw[i] = 0; goal[i * 3] = goal[i * 3 + 1] = goal[i * 3 + 2] = 0; }
    for (let k = 0; k < sn.length; k++) {
      const s0 = S[k], s1 = S[k + 1];
      let cnt = 0, M = 0, cx = 0, cy = 0, cz = 0, rx = 0, ry = 0, rz = 0;
      for (let j = s0; j < s1; j++) {
        let ok = 1;
        for (let q = j * RINGS, qe = q + RINGS; q < qe; q++) { const e = P[q]; if (e < 0) break; if (sw[e] <= 0) { ok = 0; break; } }
        on[j] = ok;
        if (!ok) continue;
        const i = N[j] * 3, mi = m[N[j]];
        cnt++; M += mi;
        cx += mi * x[i]; cy += mi * x[i + 1]; cz += mi * x[i + 2];
        rx += mi * r[i]; ry += mi * r[i + 1]; rz += mi * r[i + 2];
      }
      if (cnt < 3) continue;
      cx /= M; cy /= M; cz /= M; rx /= M; ry /= M; rz /= M;
      A.fill(0);
      for (let j = s0; j < s1; j++) {
        if (!on[j]) continue;
        const i = N[j] * 3, mi = m[N[j]];
        const px = x[i] - cx, py = x[i + 1] - cy, pz = x[i + 2] - cz;
        const qx = (r[i] - rx) * mi, qy = (r[i + 1] - ry) * mi, qz = (r[i + 2] - rz) * mi;
        A[0] += px * qx; A[1] += px * qy; A[2] += px * qz; A[3] += py * qx; A[4] += py * qy; A[5] += py * qz; A[6] += pz * qx; A[7] += pz * qy; A[8] += pz * qz;
      }
      extractRotation(A, this.clQ, k * 4, 2);
      quatToMat(this.clQ, k * 4, R);
      for (let j = s0; j < s1; j++) {
        if (!on[j]) continue;
        const node = N[j], i = node * 3;
        const qx = r[i] - rx, qy = r[i + 1] - ry, qz = r[i + 2] - rz;
        goal[i] += cx + R[0] * qx + R[1] * qy + R[2] * qz;
        goal[i + 1] += cy + R[3] * qx + R[4] * qy + R[5] * qz;
        goal[i + 2] += cz + R[6] * qx + R[7] * qy + R[8] * qz;
        gw[node] += 1;
      }
    }
    const NR = this.nodeRigid;
    for (let k = 0; k < sn.length; k++) {
      const i = sn[k];
      if (gw[i] <= 0) continue;
      const beta = NR[i];
      const o = i * 3, inv = 1 / gw[i];
      x[o] += (goal[o] * inv - x[o]) * beta;
      x[o + 1] += (goal[o + 1] * inv - x[o + 1]) * beta;
      x[o + 2] += (goal[o + 2] * inv - x[o + 2]) * beta;
    }
  }

  /** A flat plate: every node in front of it (within its width) stays on the side it pushes toward. */
  private solvePlate(c: Contactor, a0: number, a1: number): void {
    const x = this.x, xp = this.xp, m = this.m, r = c.radius, R2 = c.half * c.half;
    const cx = c.sx + (c.ex - c.sx) * a1, cy = c.sy + (c.ey - c.sy) * a1, cz = c.sz + (c.ez - c.sz) * a1;
    const mvx = (c.ex - c.sx) * (a1 - a0), mvy = (c.ey - c.sy) * (a1 - a0), mvz = (c.ez - c.sz) * (a1 - a0);
    c.cx = cx; c.cy = cy; c.cz = cz;
    const nx = c.dirX, ny = c.dirY, nz = c.dirZ;
    let hits = 0;
    for (let i = 0; i < this.n; i++) {
      const o = i * 3, dx = x[o] - cx, dy = x[o + 1] - cy, dz = x[o + 2] - cz;
      const s = dx * nx + dy * ny + dz * nz;
      if (s >= r || s < -4 * r || dx * dx + dy * dy + dz * dz - s * s > R2) continue;
      const pen = r - s;
      let tx = x[o] - xp[o] - mvx, ty = x[o + 1] - xp[o + 1] - mvy, tz = x[o + 2] - xp[o + 2] - mvz;
      const tn = tx * nx + ty * ny + tz * nz;
      tx -= tn * nx; ty -= tn * ny; tz -= tn * nz;
      const fx = nx * pen - tx * c.friction, fy = ny * pen - ty * c.friction, fz = nz * pen - tz * c.friction;
      x[o] += fx; x[o + 1] += fy; x[o + 2] += fz;
      c.fx -= m[i] * fx; c.fy -= m[i] * fy; c.fz -= m[i] * fz;
      if (this.isSurf[i]) hits++;
    }
    if (hits) { c.touching = true; c.area = Math.max(c.area, hits * 0.5); }
  }

  private solveContactor(c: Contactor, h: number, a0: number, a1: number, sub: number): void {
    const x = this.x, xp = this.xp, w = this.w, m = this.m, S = this.surf;
    let cx = c.sx + (c.ex - c.sx) * a1, cy = c.sy + (c.ey - c.sy) * a1, cz = c.sz + (c.ez - c.sz) * a1;
    const px = c.sx + (c.ex - c.sx) * a0, py = c.sy + (c.ey - c.sy) * a0, pz = c.sz + (c.ez - c.sz) * a0;
    c.cx = cx; c.cy = cy; c.cz = cz;
    const r = c.radius;
    const mvx = cx - px, mvy = cy - py, mvz = cz - pz;
    // A roller is a row of spheres: each triangle and node meets the sphere at the nearest point of the axis.
    const cap = c.shape === Shape.Capsule, mx = cx, my = cy, mz = cz;
    const along = (qx: number, qy: number, qz: number) => {
      const t = Math.max(-c.half, Math.min(c.half, (qx - mx) * c.axX + (qy - my) * c.axY + (qz - mz) * c.axZ));
      cx = mx + c.axX * t; cy = my + c.axY * t; cz = mz + c.axZ * t;
    };
    const fr = c.friction;
    // Surface triangles: sphere vs triangle with barycentric distribution.
    const nt = S.length / 3;
    const q = TMP;
    for (let t = 0; t < nt; t++) {
      const a = S[t * 3], b = S[t * 3 + 1], d = S[t * 3 + 2];
      const ia = a * 3, ib = b * 3, id = d * 3;
      if (cap) along((x[ia] + x[ib] + x[id]) / 3, (x[ia + 1] + x[ib + 1] + x[id + 1]) / 3, (x[ia + 2] + x[ib + 2] + x[id + 2]) / 3);
      const gx = (x[ia] + x[ib] + x[id]) / 3 - cx, gy = (x[ia + 1] + x[ib + 1] + x[id + 1]) / 3 - cy, gz = (x[ia + 2] + x[ib + 2] + x[id + 2]) / 3 - cz;
      const lim = r + this.triR[t] * 1.6;
      if (gx * gx + gy * gy + gz * gz > lim * lim) continue;
      closestOnTriangle(x, ia, ib, id, cx, cy, cz, q);
      if (cap) { along(q[0], q[1], q[2]); closestOnTriangle(x, ia, ib, id, cx, cy, cz, q); }
      // One-sided contact against the outward face: a face the finger has slipped past is pushed back
      // to the inner side, so the skin wraps the finger like a glove instead of letting it tunnel in.
      const ux = x[ib] - x[ia], uy = x[ib + 1] - x[ia + 1], uz = x[ib + 2] - x[ia + 2];
      const vx = x[id] - x[ia], vy = x[id + 1] - x[ia + 1], vz = x[id + 2] - x[ia + 2];
      let fnx = uy * vz - uz * vy, fny = uz * vx - ux * vz, fnz = ux * vy - uy * vx;
      const fl = Math.sqrt(fnx * fnx + fny * fny + fnz * fnz);
      if (fl < 1e-12) continue;
      fnx /= fl; fny /= fl; fnz /= fl;
      const sx = cx - q[0], sy = cy - q[1], sz = cz - q[2];
      const sd = sx * fnx + sy * fny + sz * fnz;
      const dd = Math.sqrt(sx * sx + sy * sy + sz * sz);
      let nx: number, ny: number, nz: number, pen: number;
      const facing = c.dirX * fnx + c.dirY * fny + c.dirZ * fnz;
      // Only a face whose interior lies under the finger can have been passed through.
      const inside = q[3] > 1e-4 && q[4] > 1e-4 && q[5] > 1e-4;
      if (sd < 0 && facing < -0.2 && inside) {
        if (-sd > r) continue;
        nx = -fnx; ny = -fny; nz = -fnz; pen = r - sd;
      } else {
        if (dd >= r) continue;
        pen = r - dd;
        if (dd > 1e-7) { nx = -sx / dd; ny = -sy / dd; nz = -sz / dd; } else { nx = -fnx; ny = -fny; nz = -fnz; }
      }
      const b0 = q[3], b1 = q[4], b2 = q[5];
      const wsum = w[a] * b0 * b0 + w[b] * b1 * b1 + w[d] * b2 * b2;
      if (wsum < 1e-12) continue;
      const lam = pen / wsum;
      // Tangential slip of the contact point relative to the contactor motion this substep.
      const qx0 = b0 * xp[ia] + b1 * xp[ib] + b2 * xp[id], qy0 = b0 * xp[ia + 1] + b1 * xp[ib + 1] + b2 * xp[id + 1], qz0 = b0 * xp[ia + 2] + b1 * xp[ib + 2] + b2 * xp[id + 2];
      let rx = q[0] - qx0 - mvx, ry = q[1] - qy0 - mvy, rz = q[2] - qz0 - mvz;
      const rn = rx * nx + ry * ny + rz * nz;
      rx -= rn * nx; ry -= rn * ny; rz -= rn * nz;
      c.addSlip(Math.sqrt(rx * rx + ry * ry + rz * rz) / h);
      const tl = fr / wsum;
      for (let k = 0; k < 3; k++) {
        const node = k === 0 ? a : k === 1 ? b : d;
        const bk = k === 0 ? b0 : k === 1 ? b1 : b2;
        const o = node * 3;
        const s = w[node] * bk;
        const dx = s * (lam * nx - tl * rx), dy = s * (lam * ny - tl * ry), dz = s * (lam * nz - tl * rz);
        x[o] += dx; x[o + 1] += dy; x[o + 2] += dz;
        c.fx -= m[node] * dx; c.fy -= m[node] * dy; c.fz -= m[node] * dz;
      }
      c.area += pen / r;
      c.touching = true;
    }
    // Nodes (also catches deep penetration through the surface layer).
    for (let i = 0; i < this.n; i++) {
      const o = i * 3;
      if (cap) along(x[o], x[o + 1], x[o + 2]);
      const dx = x[o] - cx, dy = x[o + 1] - cy, dz = x[o + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r) continue;
      const d = Math.sqrt(d2) || 1e-6;
      // A skin node behind the finger (on its approach side) is left to the one-sided face contact.
      if (this.isSurf[i] && (dx * c.dirX + dy * c.dirY + dz * c.dirZ) < -0.5 * d) continue;
      const pen = r - d;
      const ux = (dx / d) * pen, uy = (dy / d) * pen, uz = (dz / d) * pen;
      x[o] += ux; x[o + 1] += uy; x[o + 2] += uz;
      c.fx -= m[i] * ux; c.fy -= m[i] * uy; c.fz -= m[i] * uz;
      c.touching = true;
    }
    void sub;
  }

  /** Sets the anchor to the current mass-weighted horizontal centre. */
  setAnchorHere(): void {
    const x = this.x, m = this.m, H = this.held, M = H ? this.heldMass : this.totalMass;
    let cx = 0, cz = 0;
    for (let i = 0; i < this.n; i++) { if (H && !H[i]) continue; cx += m[i] * x[i * 3]; cz += m[i] * x[i * 3 + 2]; }
    this.anchor.x = cx / M; this.anchor.z = cz / M;
  }

  /**
   * The off hand that keeps the toy in place: an implicit (backward Euler) spring-damper acting on the
   * centre of mass only, applied as a uniform shift so it never deforms the body. Pokes from the side
   * are resisted like a held toy instead of pushing it across the table.
   */
  private solveAnchor(h: number): void {
    const x = this.x, xp = this.xp, m = this.m, H = this.held, M = H ? this.heldMass : this.totalMass, A = this.anchor;
    let cx = 0, cz = 0, vx = 0, vz = 0;
    for (let i = 0; i < this.n; i++) {
      if (H && !H[i]) continue;
      const o = i * 3, mi = m[i];
      cx += mi * x[o]; cz += mi * x[o + 2];
      vx += mi * (x[o] - xp[o]); vz += mi * (x[o + 2] - xp[o + 2]);
    }
    cx /= M; cz /= M; vx /= M * h; vz /= M * h;
    let ex = cx - A.x, ez = cz - A.z;
    const el = Math.hypot(ex, ez);
    if (el > A.dead) { const f = (el - A.dead) / el; ex *= f; ez *= f; } else { ex = 0; ez = 0; }
    const k = M * A.omega * A.omega, c = 2 * M * A.omega * A.zeta;
    const den = M / h + k * h + c;
    const nvx = (M * vx / h - k * ex) / den, nvz = (M * vz / h - k * ez) / den;
    const dx = (nvx - vx) * h, dz = (nvz - vz) * h;
    A.fx += M * dx / (h * h); A.fz += M * dz / (h * h);
    for (let i = 0; i < this.n; i++) { if (H && !H[i]) continue; x[i * 3] += dx; x[i * 3 + 2] += dz; }
  }

  /**
   * Orientation hold: the rigid rotation of the body (shape matching against rest) is pulled back by an
   * implicit spring-damper on the angular velocity, applied as a rigid rotation of the positions about
   * the centre of mass. It never deforms the toy and is stable at any stiffness.
   */
  private solveOrient(h: number): void {
    const x = this.x, xp = this.xp, m = this.m, r = this.rest, n = this.n, H = this.held, M = H ? this.heldMass : this.totalMass;
    let cx = 0, cy = 0, cz = 0, rx = 0, ry = 0, rz = 0;
    for (let i = 0; i < n; i++) {
      if (H && !H[i]) continue;
      const o = i * 3, mi = m[i];
      cx += mi * x[o]; cy += mi * x[o + 1]; cz += mi * x[o + 2];
      rx += mi * r[o]; ry += mi * r[o + 1]; rz += mi * r[o + 2];
    }
    cx /= M; cy /= M; cz /= M; rx /= M; ry /= M; rz /= M;
    const A = OR_A, I = OR_I, Ii = OR_II;
    A.fill(0); I.fill(0);
    let Lx = 0, Ly = 0, Lz = 0;
    const ih = 1 / h;
    for (let i = 0; i < n; i++) {
      if (H && !H[i]) continue;
      const o = i * 3, mi = m[i];
      const px = x[o] - cx, py = x[o + 1] - cy, pz = x[o + 2] - cz;
      const qx = (r[o] - rx) * mi, qy = (r[o + 1] - ry) * mi, qz = (r[o + 2] - rz) * mi;
      A[0] += px * qx; A[1] += px * qy; A[2] += px * qz; A[3] += py * qx; A[4] += py * qy; A[5] += py * qz; A[6] += pz * qx; A[7] += pz * qy; A[8] += pz * qz;
      const vx = (x[o] - xp[o]) * ih, vy = (x[o + 1] - xp[o + 1]) * ih, vz = (x[o + 2] - xp[o + 2]) * ih;
      Lx += mi * (py * vz - pz * vy); Ly += mi * (pz * vx - px * vz); Lz += mi * (px * vy - py * vx);
      const r2 = px * px + py * py + pz * pz;
      I[0] += mi * (r2 - px * px); I[4] += mi * (r2 - py * py); I[8] += mi * (r2 - pz * pz);
      I[1] -= mi * px * py; I[2] -= mi * px * pz; I[5] -= mi * py * pz;
    }
    I[3] = I[1]; I[6] = I[2]; I[7] = I[5];
    if (inv3(I, 0, Ii, 0) <= 1e-12) return;
    const wx = Ii[0] * Lx + Ii[1] * Ly + Ii[2] * Lz, wy = Ii[3] * Lx + Ii[4] * Ly + Ii[5] * Lz, wz = Ii[6] * Lx + Ii[7] * Ly + Ii[8] * Lz;
    extractRotation(A, this.orientQ, 0, 2);
    let q = this.orientQ;
    // A piece picked up after a cut is held the way it lies: the spring acts on the rotation away from that.
    const tq = this.orient.target;
    if (tq) { mulQuatConj(this.orientQ, tq, OR_Q); q = OR_Q; }
    const sg = q[3] < 0 ? -1 : 1;
    const ang = 2 * Math.acos(Math.min(1, Math.abs(q[3])));
    const al = Math.hypot(q[0], q[1], q[2]);
    const k = al > 1e-9 ? (ang * sg) / al : 0;
    const thx = q[0] * k, thy = q[1] * k, thz = q[2] * k;
    const kap = this.orient.omega * this.orient.omega, c = 2 * this.orient.zeta * this.orient.omega;
    const den = ih + kap * h + c;
    const nwx = (wx * ih - kap * thx) / den, nwy = (wy * ih - kap * thy) / den, nwz = (wz * ih - kap * thz) / den;
    const dx = (nwx - wx) * h, dy = (nwy - wy) * h, dz = (nwz - wz) * h;
    for (let i = 0; i < n; i++) {
      if (H && !H[i]) continue;
      const o = i * 3;
      const px = x[o] - cx, py = x[o + 1] - cy, pz = x[o + 2] - cz;
      x[o] += dy * pz - dz * py; x[o + 1] += dz * px - dx * pz; x[o + 2] += dx * py - dy * px;
    }
  }

  private solveGrab(g: Grab, h: number): void {
    const x = this.x, w = this.w;
    const ih2 = 1 / (h * h);
    let stretch = 0;
    for (let k = 0; k < g.nodes.length; k++) {
      if (!g.held[k]) continue;
      const i = g.nodes[k], o = i * 3;
      const tx = g.tx + g.ox[k], ty = g.ty + g.oy[k], tz = g.tz + g.oz[k];
      const dx = tx - x[o], dy = ty - x[o + 1], dz = tz - x[o + 2];
      const s = w[i] / (w[i] + g.compliance * ih2);
      x[o] += dx * s; x[o + 1] += dy * s; x[o + 2] += dz * s;
      stretch = Math.max(stretch, Math.hypot(dx, dy, dz));
    }
    g.stretch = stretch;
  }

  /** Called once per frame by the world: tear nodes that are pulled further than their stickiness allows. */
  tearGrab(g: Grab): number {
    let torn = 0;
    const x = this.x;
    for (let k = 0; k < g.nodes.length; k++) {
      if (!g.held[k]) continue;
      const o = g.nodes[k] * 3;
      const d = Math.hypot(g.tx + g.ox[k] - x[o], g.ty + g.oy[k] - x[o + 1], g.tz + g.oz[k] - x[o + 2]);
      if (d > (g.limit?.[k] ?? g.breakDistance)) { g.held[k] = false; torn++; }
    }
    g.released += torn;
    return torn;
  }

  /**
   * Work mat contact. The toy rests on a soft silicone craft mat: a stiffening spring (XPBD, compliance
   * from the current sink depth) instead of a rigid plane, so the contact patch spreads under load
   * rather than kinking the shell at its edge. Coulomb friction acts on the tangential motion.
   */
  private solveTable(h: number): void {
    const x = this.x, xp = this.xp, w = this.w, fl = this.floorY, muS = this.tableFriction, nf = this.nodeFriction;
    const ih2 = 1 / (h * h), k0 = this.matStiffness, p0 = MAT_STIFFEN_DEPTH;
    for (let i = 0; i < this.n; i++) {
      const o = i * 3;
      const pen = fl - x[o + 1];
      if (pen <= 0) continue;
      const k = k0 * (1 + pen / p0);
      const dy = (pen * w[i]) / (w[i] + ih2 / k);
      x[o + 1] += dy;
      // Hard floor far below the mat surface.
      if (x[o + 1] < fl - MAT_MAX_SINK) x[o + 1] = fl - MAT_MAX_SINK;
      // Coulomb friction on the tangential displacement of this substep (normal impulse ~ dy).
      const dx = x[o] - xp[o], dz = x[o + 2] - xp[o + 2];
      const dl = Math.sqrt(dx * dx + dz * dz);
      if (dl < 1e-12) continue;
      const kf = Math.min(1, (muS * nf[i] * dy) / dl);
      x[o] -= dx * kf; x[o + 2] -= dz * kf;
    }
  }

  private selfCollide(): void {
    const x = this.x, rest = this.rest, sn = this.surfNodes, pc = this.pieceOf;
    const r = this.selfR, cell = r * 2;
    const hash = this.hash;
    for (const l of hash.values()) l.length = 0;
    for (let k = 0; k < sn.length; k++) {
      const i = sn[k] * 3;
      const key = cellKey(Math.floor(x[i] / cell), Math.floor(x[i + 1] / cell), Math.floor(x[i + 2] / cell));
      let l = hash.get(key);
      if (!l) { l = []; hash.set(key, l); }
      l.push(sn[k]);
    }
    const min = r * 2, min2 = min * min, restSkip = (min * 2.6) * (min * 2.6);
    for (let k = 0; k < sn.length; k++) {
      const a = sn[k], ia = a * 3;
      const ci = Math.floor(x[ia] / cell), cj = Math.floor(x[ia + 1] / cell), ck = Math.floor(x[ia + 2] / cell);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
        const l = hash.get(cellKey(ci + di, cj + dj, ck + dk));
        if (!l) continue;
        for (const b of l) {
          if (b <= a) continue;
          const ib = b * 3;
          const dx = x[ib] - x[ia], dy = x[ib + 1] - x[ia + 1], dz = x[ib + 2] - x[ia + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= min2) continue;
          const rx = rest[ib] - rest[ia], ry = rest[ib + 1] - rest[ia + 1], rz = rest[ib + 2] - rest[ia + 2];
          const d = Math.sqrt(d2) || 1e-6;
          let reach = min;
          if (pc && pc[a] !== pc[b]) {
            // Two pieces: solid to each other, but never pushed further apart than they were in one piece.
            reach = Math.min(min, 0.9 * Math.sqrt(rx * rx + ry * ry + rz * rz));
            if (d >= reach) continue;
          } else if (rx * rx + ry * ry + rz * rz < restSkip) continue;
          const push = (reach - d) * 0.5 / d;
          x[ia] -= dx * push; x[ia + 1] -= dy * push; x[ia + 2] -= dz * push;
          x[ib] += dx * push; x[ib + 1] += dy * push; x[ib + 2] += dz * push;
        }
      }
    }
  }

  /**
   * Creep, recovery and plastic flow of the rest state. Runs once per frame.
   * Standard linear solid: the rest lengths/volumes drift toward a fraction (relax) of the held strain
   * once it passes a small threshold (so self weight does not creep), so a held press deepens a little
   * and then stops. Unloading releases that state only at the recovery rate (slow rebound), so loading and
   * rebound have separate time constants, as in memory foam.
   * Plastic flow moves the reference itself once strain passes the yield strain.
   */
  private viscoelastic(dt: number): void {
    const x = this.x, E = this.edges, M = this.mats, nm = M.length;
    const KC = VE_KC.length >= nm ? VE_KC : (VE_KC = new Float64Array(nm * 2));
    const KR = VE_KR.length >= nm ? VE_KR : (VE_KR = new Float64Array(nm * 2));
    const KP = VE_KP.length >= nm ? VE_KP : (VE_KP = new Float64Array(nm * 2));
    for (let k = 0; k < nm; k++) {
      KC[k] = 1 - Math.exp(-M[k].creep * dt); KR[k] = 1 - Math.exp(-M[k].recover * dt); KP[k] = 1 - Math.exp(-M[k].plastic * dt);
    }
    const EM = this.edgeMat, TMt = this.tetMat, fluid = this.fluidTet;
    const nE = E.length / 2;
    for (let e = 0; e < nE; e++) {
      const a = E[e * 2] * 3, b = E[e * 2 + 1] * 3;
      const l = Math.hypot(x[b] - x[a], x[b + 1] - x[a + 1], x[b + 2] - x[a + 2]);
      const ref = this.e0[e], orig = this.e00[e];
      const s = l / ref - 1;
      this.eStrain[e] = s;
      const mi = EM[e], kc = KC[mi], kr = KR[mi], kp = KP[mi], relax = M[mi].relax, ys = M[mi].yieldStrain;
      let r = this.eRest[e];
      const ex = l - this.eMade[e];
      const wc = kc * Math.min(1, Math.max(0, (Math.abs(ex) / ref - CREEP_ONSET) / CREEP_RAMP));
      // Loading: the internal state follows the held strain at the creep rate. Unloading: it lets go only
      // at the recovery rate, so a slow foam keeps its dent and rises back over seconds.
      const tgt = ref + ex * relax;
      r += (tgt - r) * (Math.abs(tgt - ref) > Math.abs(r - ref) ? wc : kr) + (ref - r) * kr;
      if (kp > 0 && Math.abs(s) > ys) {
        const f = kp * Math.min(1, (Math.abs(s) - ys) / Math.max(0.05, ys));
        const nr = Math.min(orig * 1.5, Math.max(orig * 0.6, ref + (r - ref) * f));
        // The flowed shape becomes the new unloaded shape: excess strain is measured from it from now on.
        this.eMade[e] += nr - ref;
        this.e0[e] = nr;
      }
      this.eRest[e] = Math.min(orig * 1.6, Math.max(orig * 0.55, r));
    }
    const T = this.tets;
    for (let t = 0; t < this.nT; t++) {
      const i0 = T[t * 4] * 3, i1 = T[t * 4 + 1] * 3, i2 = T[t * 4 + 2] * 3, i3 = T[t * 4 + 3] * 3;
      const e1x = x[i1] - x[i0], e1y = x[i1 + 1] - x[i0 + 1], e1z = x[i1 + 2] - x[i0 + 2];
      const e2x = x[i2] - x[i0], e2y = x[i2 + 1] - x[i0 + 1], e2z = x[i2 + 2] - x[i0 + 2];
      const e3x = x[i3] - x[i0], e3y = x[i3 + 1] - x[i0 + 1], e3z = x[i3 + 2] - x[i0 + 2];
      const V = (e1x * (e2y * e3z - e2z * e3y) - e1y * (e2x * e3z - e2z * e3x) + e1z * (e2x * e3y - e2y * e3x)) / 6;
      const ref = this.v0[t], orig = this.v00[t];
      this.J[t] = V / ref;
      let st = 0;
      for (let k = 0; k < 6; k++) st = Math.max(st, Math.abs(this.eStrain[this.tetEdges[t * 6 + k]]));
      this.strain[t] = st;
      // A fluid tet's volume is its fluid content (fluid.ts sets vRest / v0).
      if (fluid[t]) continue;
      const mi = TMt[t], kc = KC[mi], kr = KR[mi], kp = KP[mi], relax = M[mi].relax;
      let r = this.vRest[t];
      const exV = V - this.vMade[t];
      const wc = kc * Math.min(1, Math.max(0, (Math.abs(exV) / ref - CREEP_ONSET) / CREEP_RAMP));
      const tgtV = ref + exV * relax;
      if (V > 0) r += (tgtV - r) * (Math.abs(tgtV - ref) > Math.abs(r - ref) ? wc : kr);
      r += (ref - r) * kr;
      if (kp > 0 && Math.abs(V / ref - 1) > M[mi].yieldStrain) {
        const nr = Math.min(orig * 1.4, Math.max(orig * 0.6, ref + (r - ref) * kp));
        this.vMade[t] += nr - ref;
        this.v0[t] = nr;
      }
      this.vRest[t] = Math.min(orig * 1.6, Math.max(orig * 0.45, r));
    }
  }

  /** Rotation of tet t relative to its original rest shape (warm-started polar decomposition). */
  tetRotation(t: number, R: Float64Array): void {
    const x = this.x, T = this.tets, D = TMP9a, F = TMP9b;
    const i0 = T[t * 4] * 3, i1 = T[t * 4 + 1] * 3, i2 = T[t * 4 + 2] * 3, i3 = T[t * 4 + 3] * 3;
    for (let r = 0; r < 3; r++) { D[r * 3] = x[i1 + r] - x[i0 + r]; D[r * 3 + 1] = x[i2 + r] - x[i0 + r]; D[r * 3 + 2] = x[i3 + r] - x[i0 + r]; }
    mul3(D, 0, this.D00inv, t * 9, F, 0);
    extractRotation(F, this.q, t * 4, 6);
    quatToMat(this.q, t * 4, R);
  }

  /** Volume of the closed surface (divergence theorem). */
  volume(): number {
    const s = this.surf, x = this.x;
    let v = 0;
    for (let t = 0; t < s.length; t += 3) {
      const a = s[t] * 3, b = s[t + 1] * 3, c = s[t + 2] * 3;
      v += x[a] * (x[b + 1] * x[c + 2] - x[b + 2] * x[c + 1]) - x[a + 1] * (x[b] * x[c + 2] - x[b + 2] * x[c]) + x[a + 2] * (x[b] * x[c + 1] - x[b + 1] * x[c]);
    }
    return v / 6;
  }

  /** Mean node displacement from the original rest pose with rigid translation and rotation removed. */
  deformation(): number {
    const x = this.x, r = this.rest, H = this.held;
    let n = this.n;
    let cx = 0, cy = 0, cz = 0, rx = 0, ry = 0, rz = 0;
    if (H) return this.deformationOf(H);
    for (let i = 0; i < n; i++) { cx += x[i * 3]; cy += x[i * 3 + 1]; cz += x[i * 3 + 2]; rx += r[i * 3]; ry += r[i * 3 + 1]; rz += r[i * 3 + 2]; }
    cx /= n; cy /= n; cz /= n; rx /= n; ry /= n; rz /= n;
    const A = TMP9a;
    A.fill(0);
    for (let i = 0; i < n; i++) {
      const px = x[i * 3] - cx, py = x[i * 3 + 1] - cy, pz = x[i * 3 + 2] - cz;
      const qx = r[i * 3] - rx, qy = r[i * 3 + 1] - ry, qz = r[i * 3 + 2] - rz;
      A[0] += px * qx; A[1] += px * qy; A[2] += px * qz; A[3] += py * qx; A[4] += py * qy; A[5] += py * qz; A[6] += pz * qx; A[7] += pz * qy; A[8] += pz * qz;
    }
    extractRotation(A, this.bodyQ, 0, 6);
    const R = TMP9b;
    quatToMat(this.bodyQ, 0, R);
    let s = 0;
    for (let i = 0; i < n; i++) {
      const qx = r[i * 3] - rx, qy = r[i * 3 + 1] - ry, qz = r[i * 3 + 2] - rz;
      s += Math.hypot(x[i * 3] - cx - (R[0] * qx + R[1] * qy + R[2] * qz), x[i * 3 + 1] - cy - (R[3] * qx + R[4] * qy + R[5] * qz), x[i * 3 + 2] - cz - (R[6] * qx + R[7] * qy + R[8] * qz));
    }
    return s / n;
  }

  /** The same for the piece in the hand (after a cut): pieces falling apart are not deformation. */
  private deformationOf(H: Uint8Array): number {
    const x = this.x, r = this.rest, A = TMP9a, R = TMP9b, c = [0, 0, 0, 0, 0, 0];
    let cnt = 0, s = 0;
    for (let i = 0; i < this.n; i++) if (H[i]) { for (let k = 0; k < 3; k++) { c[k] += x[i * 3 + k]; c[3 + k] += r[i * 3 + k]; } cnt++; }
    if (!cnt) return 0;
    for (let k = 0; k < 6; k++) c[k] /= cnt;
    A.fill(0);
    for (let i = 0; i < this.n; i++) if (H[i]) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) A[a * 3 + b] += (x[i * 3 + a] - c[a]) * (r[i * 3 + b] - c[3 + b]);
    extractRotation(A, this.bodyQ, 0, 6);
    quatToMat(this.bodyQ, 0, R);
    for (let i = 0; i < this.n; i++) if (H[i]) {
      const qx = r[i * 3] - c[3], qy = r[i * 3 + 1] - c[4], qz = r[i * 3 + 2] - c[5];
      s += Math.hypot(x[i * 3] - c[0] - (R[0] * qx + R[1] * qy + R[2] * qz), x[i * 3 + 1] - c[1] - (R[3] * qx + R[4] * qy + R[5] * qz), x[i * 3 + 2] - c[2] - (R[6] * qx + R[7] * qy + R[8] * qz));
    }
    return s / cnt;
  }
  /** Rigid rotation of the body relative to rest (updated by deformation()). */
  readonly bodyQ = new Float64Array([0, 0, 0, 1]);

  kinetic(): number {
    let e = 0;
    for (let i = 0; i < this.n; i++) e += 0.5 * this.m[i] * (this.v[i * 3] ** 2 + this.v[i * 3 + 1] ** 2 + this.v[i * 3 + 2] ** 2);
    return e;
  }

  isFinite(): boolean {
    for (let i = 0; i < this.x.length; i++) if (!Number.isFinite(this.x[i])) return false;
    return true;
  }
}

const TMP = new Float64Array(6);
const PAIRS = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
let PAIR_N = new Float64Array(0);
const OR_Q = new Float64Array(4);
/** out = a * conj(b) */
function mulQuatConj(a: Float64Array, b: Float64Array, out: Float64Array): void {
  const [ax, ay, az, aw] = a, bx = -b[0], by = -b[1], bz = -b[2], bw = b[3];
  out[0] = aw * bx + ax * bw + ay * bz - az * by; out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw; out[3] = aw * bw - ax * bx - ay * by - az * bz;
}
let VE_KC = new Float64Array(8), VE_KR = new Float64Array(8), VE_KP = new Float64Array(8);
const TMP9a = new Float64Array(9), TMP9b = new Float64Array(9);

function cellKey(i: number, j: number, k: number): number {
  return ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512);
}

export function det3(m: Float64Array, o: number): number {
  return m[o] * (m[o + 4] * m[o + 8] - m[o + 5] * m[o + 7]) - m[o + 1] * (m[o + 3] * m[o + 8] - m[o + 5] * m[o + 6]) + m[o + 2] * (m[o + 3] * m[o + 7] - m[o + 4] * m[o + 6]);
}

/** Inverse of a row-major 3x3 at m[o]; returns the determinant. */
export function inv3(m: Float64Array, o: number, out: Float64Array, oo: number): number {
  const a = m[o], b = m[o + 1], c = m[o + 2], d = m[o + 3], e = m[o + 4], f = m[o + 5], g = m[o + 6], h = m[o + 7], i = m[o + 8];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const id = Math.abs(det) > 1e-14 ? 1 / det : 0;
  out[oo] = A * id; out[oo + 1] = -(b * i - c * h) * id; out[oo + 2] = (b * f - c * e) * id;
  out[oo + 3] = B * id; out[oo + 4] = (a * i - c * g) * id; out[oo + 5] = -(a * f - c * d) * id;
  out[oo + 6] = C * id; out[oo + 7] = -(a * h - b * g) * id; out[oo + 8] = (a * e - b * d) * id;
  return det;
}

function mul3(a: Float64Array, oa: number, b: Float64Array, ob: number, out: Float64Array, oo: number): void {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    out[oo + r * 3 + c] = a[oa + r * 3] * b[ob + c] + a[oa + r * 3 + 1] * b[ob + 3 + c] + a[oa + r * 3 + 2] * b[ob + 6 + c];
  }
}

export function quatToMat(q: Float64Array, o: number, R: Float64Array): void {
  const x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3];
  R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - z * w); R[2] = 2 * (x * z + y * w);
  R[3] = 2 * (x * y + z * w); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - x * w);
  R[6] = 2 * (x * z - y * w); R[7] = 2 * (y * z + x * w); R[8] = 1 - 2 * (x * x + y * y);
}

/** Müller et al. 2016, "A Robust Method to Extract the Rotational Part of Deformations". Warm-started quaternion. */
const SM_A = new Float64Array(9), SM_R = new Float64Array(9);
const OR_A = new Float64Array(9), OR_I = new Float64Array(9), OR_II = new Float64Array(9);
/** Cluster radius of the coating shape matching, in surface edges (read when a body is built). Wider is
 *  stiffer and costs more: 2 rings roughly doubles the coated toy's firmness, 3 rings ~2.6x. */
/** Excess strain (over the made pose) where creep starts, and the ramp to full creep. */
export const CREEP_ONSET = 0.01, CREEP_RAMP = 0.05;
export const SHELL_SM = { rings: 2 };

export function extractRotation(A: Float64Array, q: Float64Array, o: number, iterations: number): void {
  const R = ROT;
  for (let it = 0; it < iterations; it++) {
    quatToMat(q, o, R);
    // omega = sum_i r_i x a_i / (|sum r_i . a_i| + eps), r_i / a_i are columns.
    let ox = 0, oy = 0, oz = 0, dot = 0;
    for (let c = 0; c < 3; c++) {
      const rx = R[c], ry = R[3 + c], rz = R[6 + c];
      const ax = A[c], ay = A[3 + c], az = A[6 + c];
      ox += ry * az - rz * ay; oy += rz * ax - rx * az; oz += rx * ay - ry * ax;
      dot += rx * ax + ry * ay + rz * az;
    }
    const s = 1 / (Math.abs(dot) + 1e-9);
    ox *= s; oy *= s; oz *= s;
    const wl = Math.sqrt(ox * ox + oy * oy + oz * oz);
    if (wl < 1e-9) break;
    const half = wl * 0.5, sn = Math.sin(half) / wl;
    const ax = ox * sn, ay = oy * sn, az = oz * sn, aw = Math.cos(half);
    const bx = q[o], by = q[o + 1], bz = q[o + 2], bw = q[o + 3];
    let nx = aw * bx + ax * bw + ay * bz - az * by;
    let ny = aw * by - ax * bz + ay * bw + az * bx;
    let nz = aw * bz + ax * by - ay * bx + az * bw;
    let nw = aw * bw - ax * bx - ay * by - az * bz;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw) || 1;
    nx /= l; ny /= l; nz /= l; nw /= l;
    q[o] = nx; q[o + 1] = ny; q[o + 2] = nz; q[o + 3] = nw;
  }
}
const ROT = new Float64Array(9);

