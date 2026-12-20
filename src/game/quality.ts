// Default quality for a device that has no saved choice. Pure (tested); the browser probe is separate.
// Basis (PERFORMANCE.md): on an Intel UHD integrated GPU, 'high' ran ~49-51 fps and 'medium' ~55-59 fps at 1x,
// so integrated GPUs start at 'medium'. A saved user choice always wins.
import type { Quality } from '../physics/world';

export type GpuTier = 'software' | 'integrated' | 'discrete' | 'unknown';

export function gpuTier(renderer: string): GpuTier {
  if (!renderer) return 'unknown';
  if (/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(renderer)) return 'software';
  // 'discrete' means a discrete-class GPU: Apple Silicon ('Apple GPU' / 'Apple M…') is integrated but performs in that class.
  if (/NVIDIA|GeForce|RTX|Quadro|Radeon\s*(RX|Pro)|Intel\(R\) Arc|\bArc\s*A\d|Apple M\d|Apple GPU/i.test(renderer)) return 'discrete';
  if (/Intel|Mali|Adreno|PowerVR|Radeon\(TM\) Graphics|Radeon Graphics|Vega \d+ Graphics/i.test(renderer)) return 'integrated';
  return 'unknown';
}

export function pickQuality(o: { mobile: boolean; cores: number; renderer: string }): Quality {
  const tier = gpuTier(o.renderer);
  if (tier === 'software') return 'low';
  // Phone GPUs are all integrated; core count separates current flagships from older phones.
  if (o.mobile) return o.cores >= 8 ? 'medium' : 'low';
  if (tier === 'integrated') return 'medium';
  return o.cores >= 8 ? 'high' : 'medium';
}

/** Reads the GPU renderer string with a throwaway WebGL2 context (released immediately). */
export function probeRenderer(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const s = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return s;
  } catch { return ''; }
}
