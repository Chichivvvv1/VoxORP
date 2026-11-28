import React, { useEffect, useRef } from 'react';

interface WaveformVisualizerProps {
  mode: 'idle' | 'tx' | 'rx';
  level: number;
  reducedMotion?: boolean;
}

export const WaveformVisualizer: React.FC<WaveformVisualizerProps> = ({
  mode,
  level,
  reducedMotion = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const historyRef = useRef<number[]>(new Array(36).fill(0.05));
  const modeRef = useRef(mode);
  const levelRef = useRef(level);

  modeRef.current = mode;
  levelRef.current = level;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTick = 0;

    const draw = (time: number) => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const targetW = Math.floor(rect.width * dpr);
        const targetH = Math.floor(rect.height * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
      }

      if (time - lastTick > (reducedMotion ? 160 : 45)) {
        lastTick = time;
        const currentMode = modeRef.current;
        const amp = currentMode === 'idle' ? 0.04 : Math.max(0.1, Math.min(1, levelRef.current));
        const arr = historyRef.current;
        arr.shift();
        arr.push(amp);
      }

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const bars = historyRef.current;
      const count = bars.length;
      const gap = w * 0.012;
      const barWidth = Math.max(2, (w - gap * (count - 1)) / count);
      const activeMode = modeRef.current;

      const color =
        activeMode === 'tx'
          ? '#FF4D2D'
          : activeMode === 'rx'
          ? '#10B981'
          : document.documentElement.classList.contains('dark')
          ? 'rgba(148, 163, 184, 0.25)'
          : 'rgba(100, 116, 139, 0.25)';

      ctx.fillStyle = color;

      for (let i = 0; i < count; i++) {
        const v = bars[i];
        const barH = Math.max(4, v * (h * 0.86));
        const x = i * (barWidth + gap);
        const y = (h - barH) / 2;
        const radius = Math.min(barWidth / 2, 4);

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, radius);
        ctx.fill();
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  return (
    <canvas
      ref={canvasRef}
      className="h-14 w-full block"
      aria-label="Indicateur audio en direct"
    />
  );
};
