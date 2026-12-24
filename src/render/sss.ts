// The surface shader of the toy: three's physical material plus
// - a subsurface-scattering approximation for gels, foams and sugar glass (wrapped diffuse and a view-dependent
//   back-light term), and compression darkening driven by the solver's per-tet volume ratio;
// - colour modes (gradient, rainbow, marble, galaxy, pearl, metal, neon) computed from the made shape, so they stay
//   on the material however it is squashed or broken;
// - what is painted on the toy: two small 3D textures in the made shape (colour and finish, see paint.ts);
// - per-place finish (roughness, clearcoat, see-through) of a coat that is made of several materials;
// - the inside of the toy for cut faces and the cross-section: core swirl, regions, sacs with their walls and level.
import * as THREE from 'three';
import type { ColorMode } from '../game/recipe';
import type { Bounds } from '../geometry/tetmesh';

export interface SSSParams {
  amount: number;      // 0..1 strength of light transport
  tint: THREE.Color;   // colour of scattered light (linear)
  wrap: number;        // diffuse wrap
  squash: number;      // darkening per unit of compression (needs the aSquash attribute)
}

export const MODES: ColorMode[] = ['solid', 'gradient', 'rainbow', 'marble', 'galaxy', 'pearl', 'metal', 'neon'];
export const MAX_REGIONS = 4, MAX_SACS = 6;

/** Things only some surfaces have. Each needs the made position (attribute aMade). */
export interface LookParams {
  bounds: Bounds;
  mode?: { mode: ColorMode; c1: THREE.Color; c2: THREE.Color };
  /** Attribute aFin: roughness, clearcoat, opacity, how much of the colour mode shows. */
  fin?: boolean;
  /** Painted colour (premultiplied sRGB + coverage) and finish (roughness, metal, pearl, glow). */
  paint?: { color: THREE.Data3DTexture; finish: THREE.Data3DTexture; min: THREE.Vector3; size: THREE.Vector3 };
  inside?: InsideUniforms;
}

/** The core as made: uniforms of the interior shader (see inside.ts). */
export type InsideUniforms = Record<'uSwirl' | 'uPores' | 'uCore2' | 'uRegN' | 'uRegA' | 'uRegS' | 'uRegC' | 'uSacN' | 'uSacP' | 'uSacR' | 'uSacC' | 'uSacI' | 'uSacD', THREE.IUniform>;

const NOISE = /* glsl */`
float hash31(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) {
	vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
		mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { return vnoise(p) * 0.55 + vnoise(p * 2.1 + 7.3) * 0.29 + vnoise(p * 4.3 + 1.7) * 0.16; }
vec3 toLin(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
vec3 hueRing(float h) { return clamp(abs(fract(h + vec3(0.0, 0.6667, 0.3333)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
vec3 pearly(vec3 c, float nv) { return mix(c, c * (0.75 + 0.55 * cos(6.2832 * (nv * 1.1 + vec3(0.0, 0.33, 0.67)))) + 0.05, 0.6); }
`;

const MODE_GLSL = /* glsl */`
uniform vec3 uC1; uniform vec3 uC2;
// Colour of the material at a made point; also sets how it shines.
vec3 modeColor(vec3 p, vec3 u, float nv, inout float rough, inout float metal, inout vec3 glow) {
	#if LOOK_MODE == 1
		return mix(uC1, uC2, smoothstep(0.12, 0.88, u.y));
	#elif LOOK_MODE == 2
		return toLin(mix(vec3(1.0), hueRing(u.y * 0.85 + 0.02), 0.62));
	#elif LOOK_MODE == 3
		float v = fbm(p * 2.2) * 5.0 + p.y * 2.6 + p.x * 0.8;
		float vein = pow(abs(sin(v)), 0.45), fine = pow(abs(sin(v * 2.3 + fbm(p * 5.0) * 4.0)), 0.3);
		return mix(uC2, uC1, clamp(vein * 0.78 + fine * 0.3, 0.0, 1.0));
	#elif LOOK_MODE == 4
		float n = fbm(p * 1.9 + 3.1), m = fbm(p * 3.4 - 2.0);
		vec3 c = mix(uC1 * 0.16, uC1, smoothstep(0.35, 0.75, n));
		c = mix(c, uC2, smoothstep(0.5, 0.82, m) * 0.75);
		vec3 q = p * 13.0, id = floor(q);
		vec3 at = vec3(hash31(id), hash31(id + 17.0), hash31(id + 41.0)) * 0.6 + 0.2;
		float star = smoothstep(0.17, 0.02, length(fract(q) - at)) * step(0.72, hash31(id + 5.0));
		glow += vec3(1.0, 0.94, 0.8) * star * 1.4 + c * 0.12;
		return c;
	#elif LOOK_MODE == 5
		rough = min(rough, 0.24); metal = max(metal, 0.12);
		return pearly(uC1, nv);
	#elif LOOK_MODE == 6
		rough = clamp(rough * 0.6, 0.14, 0.38); metal = 0.96;
		return uC1 * (0.9 + 0.2 * vnoise(vec3(p.x * 3.0, p.y * 60.0, p.z * 3.0)));
	#elif LOOK_MODE == 7
		glow += uC1 * 0.55;
		return uC1;
	#else
		return uC1;
	#endif
}
`;

const INSIDE_GLSL = /* glsl */`
uniform float uSwirl; uniform float uPores; uniform vec3 uCore2;
uniform int uRegN; uniform vec4 uRegA[${MAX_REGIONS}]; uniform int uRegS[${MAX_REGIONS}]; uniform vec3 uRegC[${MAX_REGIONS}];
uniform int uSacN; uniform vec4 uSacP[${MAX_SACS}]; uniform vec4 uSacR[${MAX_SACS}]; uniform vec3 uSacC[${MAX_SACS}]; uniform vec3 uSacI[${MAX_SACS}]; uniform vec4 uSacD[${MAX_SACS}];
varying float vDepth;
vec3 insideColor(vec3 c, vec3 p, vec3 u, vec3 size, inout float rough, inout vec3 glow) {
	// The same two-tone swirl as on the outside.
	if (uSwirl > 0.01) {
		float w = vnoise(p * 2.2 + vec3(4.1, 0.0, -2.3)) * 2.0 - 1.0;
		c = mix(c, uCore2, clamp((sin((p.y * 3.5 + w * 4.0) * (1.0 + uSwirl * 2.0)) - (1.0 - uSwirl * 1.6)) * 2.5, 0.0, 1.0));
	}
	for (int i = 0; i < ${MAX_REGIONS}; i++) {
		if (i >= uRegN) break;
		vec4 a = uRegA[i]; int s = uRegS[i];
		bool in_ = s == 0 ? vDepth < a.w : s == 1 ? distance(p, a.xyz) < a.w : s == 2 ? u.y > 1.0 - a.w : s == 3 ? u.y < a.w : s == 4 ? u.x < a.w : u.x > 1.0 - a.w;
		if (in_) c = uRegC[i];
	}
	// Pores of a foam: small dark cells.
	if (uPores > 0.05) {
		vec3 q = p * 26.0, id = floor(q);
		float r = 0.16 + 0.24 * hash31(id + 3.0);
		c *= 1.0 - uPores * 0.45 * smoothstep(r, r * 0.4, length(fract(q) - 0.5)) * step(0.3, hash31(id));
	}
	for (int i = 0; i < ${MAX_SACS}; i++) {
		if (i >= uSacN) break;
		vec3 d = (p - uSacP[i].xyz) / uSacR[i].xyz;
		float q = length(d), wall = uSacR[i].w;
		if (q < 1.0) {
			// uSacD: how full (0 = empty), inner sac radius, see-through, shimmer.
			vec4 k = uSacD[i];
			float level = k.x * 2.0 - 1.0;
			if (d.y > level) { c = mix(c, vec3(0.30, 0.22, 0.24), 0.62); rough = 0.6; }
			else {
				c = q < k.y ? uSacI[i] : uSacC[i];
				if (k.w > 1.5) c = toLin(mix(vec3(1.0), hueRing(d.y * 0.4 + d.x * 0.25), 0.7));
				else if (k.w > 0.5) { vec3 g = p * 18.0, id = floor(g); float e = step(0.55, hash31(id)) * smoothstep(0.42, 0.3, length(fract(g) - 0.5)); c = mix(c, toLin(mix(vec3(1.0), hueRing(hash31(id + 9.0)), 0.55)), e); }
				rough = 0.08; glow += c * 0.06;
			}
		} else if (q < 1.0 + wall) { c = mix(c, vec3(1.0, 0.93, 0.88), 0.55); rough = 0.35; }
	}
	return c;
}
`;

export function applySSS(mat: THREE.MeshPhysicalMaterial, p: SSSParams, squash: boolean, look?: LookParams): { uniforms: Record<string, THREE.IUniform> } {
  const uniforms: Record<string, THREE.IUniform> = {
    uSss: { value: p.amount }, uSssTint: { value: p.tint }, uWrap: { value: p.wrap }, uSquash: { value: p.squash },
  };
  const mode = look?.mode ? MODES.indexOf(look.mode.mode) : 0, inside = !!look?.inside, paint = !!look?.paint, fin = !!look?.fin;
  const made = !!look && (mode > 0 || inside || paint);
  if (look) {
    const B = look.bounds;
    uniforms.uBMin = { value: new THREE.Vector3(...B.min) };
    uniforms.uBSize = { value: new THREE.Vector3(B.max[0] - B.min[0], B.max[1] - B.min[1], B.max[2] - B.min[2]) };
    if (look.mode) { uniforms.uC1 = { value: look.mode.c1 }; uniforms.uC2 = { value: look.mode.c2 }; }
    if (look.inside) Object.assign(uniforms, look.inside);
    if (look.paint) {
      uniforms.uPaintC = { value: look.paint.color }; uniforms.uPaintF = { value: look.paint.finish };
      uniforms.uPMin = { value: look.paint.min }; uniforms.uPSize = { value: look.paint.size };
    }
  }
  const key = `sss${squash ? 1 : 0}${made ? 'm' + mode : ''}${inside ? 'i' : ''}${paint ? 'p' : ''}${fin ? 'f' : ''}`;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    let vh = '', vb = '', fh = 'uniform float uSss;\nuniform vec3 uSssTint;\nuniform float uWrap;\nuniform float uSquash;\n';
    if (squash) { vh += 'attribute float aSquash;\nvarying float vSquash;\n'; vb += '\n\tvSquash = aSquash;'; fh += 'varying float vSquash;\n'; }
    if (made) { vh += 'attribute vec3 aMade;\nvarying vec3 vMade;\n'; vb += '\n\tvMade = aMade;'; fh += 'varying vec3 vMade;\nuniform vec3 uBMin;\nuniform vec3 uBSize;\n' + NOISE; }
    if (fin) { vh += 'attribute vec4 aFin;\nvarying vec4 vFin;\n'; vb += '\n\tvFin = aFin;'; fh += 'varying vec4 vFin;\n'; }
    if (inside) { vh += 'attribute float aDepth;\nvarying float vDepth;\n'; vb += '\n\tvDepth = aDepth;'; fh += INSIDE_GLSL; }
    if (mode) fh += `#define LOOK_MODE ${mode}\n` + MODE_GLSL;
    if (paint) fh += 'uniform highp sampler3D uPaintC;\nuniform highp sampler3D uPaintF;\nuniform vec3 uPMin;\nuniform vec3 uPSize;\n';
    if (vh) sh.vertexShader = vh + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>' + vb);
    let fs = sh.fragmentShader;
    // Colour and finish are worked out together where the vertex colour is applied.
    let c = '#include <color_fragment>\n\tfloat lkRough = roughness, lkMetal = metalness, lkCoat = 1.0; vec3 lkGlow = vec3(0.0);\n';
    if (fin) c += '\tlkRough = vFin.x; lkCoat = vFin.y; diffuseColor.a *= vFin.z;\n';
    if (made) c += '\tvec3 lkU = (vMade - uBMin) / uBSize;\n\tfloat lkNv = abs(dot(normalize(vNormal), normalize(vViewPosition)));\n';
    if (inside) c += '\tdiffuseColor.rgb = insideColor(diffuseColor.rgb, vMade, lkU, uBSize, lkRough, lkGlow);\n';
    if (mode) c += `\t{\n\t\tfloat r2 = lkRough, m2 = lkMetal; vec3 g2 = vec3(0.0);\n\t\tvec3 mc = modeColor(vMade, lkU, lkNv, r2, m2, g2);\n\t\tfloat w = ${fin ? 'vFin.w' : '1.0'};\n\t\tdiffuseColor.rgb = mix(diffuseColor.rgb, mc, w); lkRough = mix(lkRough, r2, w); lkMetal = mix(lkMetal, m2, w); lkGlow += g2 * w;\n\t}\n`;
    if (squash) c += `
	{
		float sq = clamp(vSquash, -0.25, 0.6);
		// Compressed filler gets denser: darker and a little more saturated; stretched gets paler.
		vec3 dense = diffuseColor.rgb * diffuseColor.rgb * 1.15;
		diffuseColor.rgb = mix(diffuseColor.rgb, dense, clamp(sq * uSquash * 1.6, 0.0, 0.7));
		diffuseColor.rgb *= 1.0 - max(sq, 0.0) * uSquash * 0.35;
		diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), max(-sq, 0.0) * 0.25);
	}\n`;
    if (paint) c += `
	{
		vec3 pu = (vMade - uPMin) / uPSize;
		vec4 pc = texture(uPaintC, pu);
		if (pc.a > 0.004) {
			vec4 pf = texture(uPaintF, pu) / pc.a;
			float cover = smoothstep(0.06, 0.94, pc.a);
			vec3 col = toLin(pc.rgb / pc.a);
			col = mix(col, pearly(col, lkNv), pf.z);
			diffuseColor.rgb = mix(diffuseColor.rgb, col, cover);
			diffuseColor.a = mix(diffuseColor.a, 1.0, cover * 0.9);
			lkRough = mix(lkRough, pf.x, cover); lkMetal = mix(lkMetal, pf.y, cover); lkCoat = mix(lkCoat, 1.0 - pf.x, cover);
			lkGlow = mix(lkGlow, col * pf.w * 0.8, cover);
		}
	}\n`;
    fs = fs.replace('#include <color_fragment>', c)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = lkRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n\tmetalnessFactor = lkMetal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += lkGlow;')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n\t#ifdef USE_CLEARCOAT\n\tmaterial.clearcoat = saturate(material.clearcoat * lkCoat);\n\t#endif')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
	#if NUM_DIR_LIGHTS > 0
	{
		vec3 sssV = normalize( vViewPosition );
		for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
			vec3 L = directionalLights[ i ].direction;
			float nl = dot( normal, L );
			float wrapped = max( 0.0, ( nl + uWrap ) / ( 1.0 + uWrap ) ) - max( 0.0, nl );
			float back = pow( clamp( dot( sssV, -normalize( L + normal * 0.45 ) ), 0.0, 1.0 ), 3.0 );
			reflectedLight.directDiffuse += directionalLights[ i ].color * uSssTint * diffuseColor.rgb * uSss * ( wrapped * 0.9 + back * 0.75 );
		}
	}
	#endif`);
    sh.fragmentShader = fh + fs;
  };
  mat.customProgramCacheKey = () => key;
  return { uniforms };
}
