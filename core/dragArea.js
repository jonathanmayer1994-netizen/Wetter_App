/**
 * BEST WEATHER — Ziehen auf einer Fläche
 * Der Schieberegler des iPhones reagiert nur, wenn der Finger genau den Griff trifft. Hier zählt die ganze Fläche.
 */

/**
 * @param {HTMLElement} area braucht `touch-action: none`, sonst scrollt stattdessen die Seite
 * @param {{ onMove: (share: number) => void, onStart?: () => void, onEnd?: () => void }} handlers share: 0 links bis 1 rechts
 */
export function bindDrag(area, { onMove, onStart, onEnd }) {
  let isDragging = false;
  const move = (e) => {
    const { left, width } = area.getBoundingClientRect();
    onMove(Math.max(0, Math.min(1, (e.clientX - left) / Math.max(1, width))));
  };
  area.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    isDragging = true;
    try {
      area.setPointerCapture(e.pointerId);
    } catch (_) { /* künstliche Ereignisse haben keinen Zeiger zum Festhalten */ }
    onStart?.();
    move(e);
  });
  area.addEventListener('pointermove', (e) => { if (isDragging) move(e); });
  const end = () => {
    if (!isDragging) return;
    isDragging = false;
    onEnd?.();
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) area.addEventListener(type, end);
}
