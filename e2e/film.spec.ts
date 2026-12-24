// A short film of the running game with its own sound, for people to look at and listen to: the 3D view and what the
// audio engine sends to the speakers, recorded in the page while real input squeezes, peels, cuts and presses the toys.
// Nothing is staged: it goes through the same keys, pointer and tools as a player. Written to e2e/results/film.webm
// (not kept in git). The test checks that the film has moving pictures and sound that does not clip.
import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { open, stats, toy, toyTime, record, ready, noErrors } from './helpers';

const show = async (page: Page, name: string) => {
  await page.goto('./#/demos');
  await page.getByRole('button', { name: `玩${name}`, exact: true }).click(); await page.waitForTimeout(250); await ready(page); await page.waitForTimeout(500);
};
const tool = (page: Page, name: string) => page.locator('.toolstrip .tool', { hasText: name }).click();
const film = (page: Page, on: boolean) => page.evaluate((v) => { const r = (window as unknown as { __film: MediaRecorder }).__film; if (v) r.resume(); else r.pause(); }, on);

test('film: a sugar shell squeezed until the jam runs, a peeled orange, a cut cake, a pressed macaron', async ({ page }) => {
  test.setTimeout(240_000);
  // What goes to the speakers also goes into the recording.
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect as (...a: unknown[]) => AudioNode, W = window as unknown as { __sound: MediaStreamAudioDestinationNode };
    AudioNode.prototype.connect = function (this: AudioNode, ...a: unknown[]) {
      if (a[0] instanceof AudioDestinationNode && this.context instanceof AudioContext) { W.__sound ??= this.context.createMediaStreamDestination(); connect.call(this, W.__sound); }
      return connect.apply(this, a);
    } as typeof AudioNode.prototype.connect;
  });
  const errors = await open(page, '#/demos');
  await page.setViewportSize({ width: 1120, height: 700 });
  await show(page, '草莓糖壳果酱');
  await page.evaluate(() => {
    const W = window as unknown as { __sound: MediaStreamAudioDestinationNode; __film: MediaRecorder; __parts: Blob[] };
    const s = (document.getElementById('gl') as HTMLCanvasElement).captureStream(30);
    s.addTrack(W.__sound.stream.getAudioTracks()[0]);
    W.__parts = []; W.__film = new MediaRecorder(s, { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 128_000 });
    W.__film.ondataavailable = (e) => W.__parts.push(e.data); W.__film.start();
  });
  let p = await toy(page);
  await page.waitForTimeout(700);
  await page.keyboard.down('Space'); await toyTime(page, 3200); await page.keyboard.up('Space'); await toyTime(page, 1500);
  const jam = await stats(page);
  await film(page, false);

  await show(page, '可剥皮橘子'); await tool(page, '剥离脆皮'); p = await toy(page);
  await film(page, true); await page.waitForTimeout(500);
  for (const [x, y, dx, dy] of [[-10, 10, 110, -90], [20, 60, -130, 30]]) {
    await page.mouse.move(p.x + x, p.y + y); await page.mouse.down(); await page.waitForTimeout(350);
    for (let i = 1; i <= 45; i++) { await page.mouse.move(p.x + x + (dx * i) / 45, p.y + y + (dy * i) / 45); await page.waitForTimeout(26); }
    await page.mouse.up(); await page.waitForTimeout(500);
  }
  await page.waitForTimeout(500);
  const peel = await stats(page);
  await film(page, false);

  await show(page, '多夹心彩色蛋糕'); await tool(page, '切割'); p = await toy(page);
  await film(page, true); await page.waitForTimeout(500);
  await page.mouse.move(p.x + 15, p.y - 190); await page.mouse.down();
  for (let i = 1; i <= 60; i++) { await page.mouse.move(p.x + 15 + i * 0.4, p.y - 190 + i * 7); await page.waitForTimeout(24); }
  await page.mouse.up(); await page.waitForTimeout(500);
  await page.keyboard.down('Space'); await toyTime(page, 1500); await page.keyboard.up('Space'); await toyTime(page, 700);
  const cut = await stats(page);
  await film(page, false);

  await show(page, '双层脆皮马卡龙'); p = await toy(page);
  await film(page, true); await page.waitForTimeout(400);
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await toyTime(page, 3000); await page.mouse.up(); await toyTime(page, 1800);
  const mac = await stats(page);

  const out = await page.evaluate(async () => {
    const W = window as unknown as { __film: MediaRecorder; __parts: Blob[] };
    await new Promise((r) => { W.__film.onstop = r; W.__film.stop(); });
    const blob = new Blob(W.__parts, { type: 'video/webm' }), buf = await blob.arrayBuffer();
    const a = await new OfflineAudioContext(1, 48000, 48000).decodeAudioData(buf.slice(0)), d = a.getChannelData(0);
    let peak = 0, sq = 0; for (const v of d) { peak = Math.max(peak, Math.abs(v)); sq += v * v; }
    const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return { data: btoa(s), seconds: a.duration, peak, rms: Math.sqrt(sq / d.length) };
  });
  writeFileSync('e2e/results/film.webm', Buffer.from(out.data, 'base64'));
  record('film', { seconds: +out.seconds.toFixed(1), kB: Math.round(out.data.length * 0.75 / 1024), peak: +out.peak.toFixed(3), rms: +out.rms.toFixed(4), jam: { cracks: jam.cracks, spilled: jam.particles }, peel: { cracks: peel.cracks, detached: peel.detached }, cut: { events: cut.events.Cut ?? 0, spilled: cut.particles }, macaron: { cracks: mac.cracks } });
  expect(jam.particles).toBeGreaterThan(50); expect(peel.detached).toBeGreaterThan(0); expect(cut.events.Cut).toBeGreaterThan(3); expect(mac.cracks).toBeGreaterThan(50);
  expect(out.seconds).toBeGreaterThan(15); expect(out.rms).toBeGreaterThan(0.001); expect(out.peak).toBeLessThan(1);
  noErrors(errors);
});
