/**
 * BEST WEATHER — Hintergrund im eigenen Thread
 * Damit bleibt die Bedienung auch bei Regen und Schnee flüssig.
 */

import { BackgroundScene } from './core/backgroundScene.js';

/** @type {BackgroundScene | null} */
let scene = null;

self.onmessage = ({ data }) => {
  if (data.canvas) scene = new BackgroundScene(data.canvas);
  if (!scene) return;
  if (data.size) scene.resize(data.size.width, data.size.height, data.size.dpr);
  if (data.mode) scene.setMode(data.mode);
  if (data.isCalm !== undefined) scene.setCalm(data.isCalm);
  if (data.isPaused !== undefined) scene.setPaused(data.isPaused);
  if (data.isLight !== undefined) scene.setLight(data.isLight);
};
