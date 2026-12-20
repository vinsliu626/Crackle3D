// Subsurface-scattering approximation for gels, foams and sugar glass, injected into three's
// physical material: wrapped diffuse plus a view-dependent back-light term (light leaking through
// thin parts), and compression darkening driven by the solver's per-tet volume ratio.
import * as THREE from 'three';

export interface SSSParams {
  amount: number;      // 0..1 strength of light transport
  tint: THREE.Color;   // colour of scattered light (linear)
  wrap: number;        // diffuse wrap
  squash: number;      // darkening per unit of compression (needs the aSquash attribute)
}

export function applySSS(mat: THREE.MeshPhysicalMaterial, p: SSSParams, squash: boolean): { uniforms: Record<string, THREE.IUniform> } {
  const uniforms: Record<string, THREE.IUniform> = {
    uSss: { value: p.amount }, uSssTint: { value: p.tint }, uWrap: { value: p.wrap }, uSquash: { value: p.squash },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    if (squash) {
      sh.vertexShader = 'attribute float aSquash;\nvarying float vSquash;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvSquash = aSquash;');
    }
    let fs = 'uniform float uSss;\nuniform vec3 uSssTint;\nuniform float uWrap;\nuniform float uSquash;\n' + (squash ? 'varying float vSquash;\n' : '') + sh.fragmentShader;
    if (squash) {
      fs = fs.replace('#include <color_fragment>', `#include <color_fragment>
	{
		float sq = clamp(vSquash, -0.25, 0.6);
		// Compressed filler gets denser: darker and a little more saturated; stretched gets paler.
		vec3 dense = diffuseColor.rgb * diffuseColor.rgb * 1.15;
		diffuseColor.rgb = mix(diffuseColor.rgb, dense, clamp(sq * uSquash * 1.6, 0.0, 0.7));
		diffuseColor.rgb *= 1.0 - max(sq, 0.0) * uSquash * 0.35;
		diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), max(-sq, 0.0) * 0.25);
	}`);
    }
    fs = fs.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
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
    sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => 'sss' + (squash ? '1' : '0');
  return { uniforms };
}
