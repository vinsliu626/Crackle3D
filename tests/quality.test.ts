import { describe, expect, it } from 'vitest';
import { gpuTier, pickQuality } from '../src/game/quality';

describe('default quality', () => {
  it('classifies GPU renderer strings', () => {
    expect(gpuTier('ANGLE (Intel, Intel(R) UHD Graphics (0x000046A3) Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe('integrated');
    expect(gpuTier('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe('discrete');
    expect(gpuTier('ANGLE (AMD, AMD Radeon RX 7800 XT Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe('discrete');
    expect(gpuTier('ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe('integrated');
    expect(gpuTier('ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe('discrete');
    expect(gpuTier('Apple GPU')).toBe('discrete');
    expect(gpuTier('Adreno (TM) 740')).toBe('integrated');
    expect(gpuTier('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe('software');
    expect(gpuTier('')).toBe('unknown');
  });
  it('picks a level from device and GPU', () => {
    expect(pickQuality({ mobile: false, cores: 16, renderer: 'ANGLE (Intel, Intel(R) UHD Graphics (0x000046A3) Direct3D11 vs_5_0 ps_5_0, D3D11)' })).toBe('medium');
    expect(pickQuality({ mobile: false, cores: 16, renderer: 'NVIDIA GeForce RTX 4070' })).toBe('high');
    expect(pickQuality({ mobile: false, cores: 4, renderer: 'NVIDIA GeForce GTX 1050' })).toBe('medium');
    expect(pickQuality({ mobile: false, cores: 16, renderer: '' })).toBe('high');
    expect(pickQuality({ mobile: true, cores: 8, renderer: 'Adreno (TM) 740' })).toBe('medium');
    expect(pickQuality({ mobile: true, cores: 4, renderer: 'Mali-G52' })).toBe('low');
    expect(pickQuality({ mobile: false, cores: 16, renderer: 'SwiftShader' })).toBe('low');
  });
});
