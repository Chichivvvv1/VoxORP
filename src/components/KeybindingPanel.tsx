import React, { useEffect, useState } from 'react';
import { Keyboard, Mouse, Check } from 'lucide-react';
import type { PttKeybinding, PttTriggerMode } from '../types/ptt';
import { formatKeyCodeLabel, formatKeybinding } from '../utils/platform';

interface KeybindingPanelProps {
  binding: PttKeybinding;
  triggerMode: PttTriggerMode;
  rogerBeep: boolean;
  backgroundKeepalive: boolean;
  volume: number;
  isDesktopApp: boolean;
  onChangeBinding: (next: PttKeybinding) => void;
  onChangeTriggerMode: (mode: PttTriggerMode) => void;
  onChangeRogerBeep: (enabled: boolean) => void;
  onChangeBackgroundKeepalive: (enabled: boolean) => void;
  onChangeVolume: (vol: number) => void;
}

const PRESETS: PttKeybinding[] = [
  { code: 'Space', label: 'Espace', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
  { code: 'F9', label: 'F9', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
  { code: 'CapsLock', label: 'Verr. Maj', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
  { code: 'ControlRight', label: 'Ctrl Droit', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
  { code: 'KeyV', label: 'Ctrl + Alt + V', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false },
  { code: 'Mouse4', label: 'Souris Précédent (B4)', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, mouseButton: 3 },
];

export const KeybindingPanel: React.FC<KeybindingPanelProps> = ({
  binding,
  triggerMode,
  rogerBeep,
  backgroundKeepalive,
  volume,
  isDesktopApp,
  onChangeBinding,
  onChangeTriggerMode,
  onChangeRogerBeep,
  onChangeBackgroundKeepalive,
  onChangeVolume,
}) => {
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    if (!capturing) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.code === 'Escape') {
        setCapturing(false);
        return;
      }

      const isPureModifier =
        e.code === 'ControlLeft' ||
        e.code === 'ControlRight' ||
        e.code === 'AltLeft' ||
        e.code === 'AltRight' ||
        e.code === 'ShiftLeft' ||
        e.code === 'ShiftRight' ||
        e.code === 'MetaLeft' ||
        e.code === 'MetaRight';

      // Allow right modifiers directly or regular key + modifier combo
      if (isPureModifier && !e.code.endsWith('Right')) {
        return;
      }

      onChangeBinding({
        code: e.code,
        label: formatKeyCodeLabel(e.code, e.key),
        ctrlKey: isPureModifier ? false : e.ctrlKey,
        altKey: isPureModifier ? false : e.altKey,
        shiftKey: isPureModifier ? false : e.shiftKey,
        metaKey: isPureModifier ? false : e.metaKey,
      });
      setCapturing(false);
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (e.button === 0 || e.button === 2) return;
      e.preventDefault();
      e.stopPropagation();
      onChangeBinding({
        code: `Mouse${e.button}`,
        label: `Bouton Souris ${e.button + 1}`,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        mouseButton: e.button,
      });
      setCapturing(false);
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('mousedown', handleMouseDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('mousedown', handleMouseDown, true);
    };
  }, [capturing, onChangeBinding]);

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Touche PTT personnalisée
            </h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {isDesktopApp
                ? 'Raccourci global actif au niveau du système même lorsque vous utilisez une autre application.'
                : 'Active dans l’app et le widget flottant. L’app Desktop (Windows/macOS/Linux) étend ce raccourci à tout le système.'}
            </p>
          </div>
          <div className="font-mono text-sm font-semibold text-[#FF4D2D] border border-[#FF4D2D]/30 bg-[#FF4D2D]/10 rounded-lg px-3 py-2 whitespace-nowrap">
            {formatKeybinding(binding)}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setCapturing((prev) => !prev)}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors min-h-[44px] ${
              capturing
                ? 'bg-[#FF4D2D] text-white'
                : 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90'
            }`}
          >
            {capturing ? <Mouse className="h-4 w-4" /> : <Keyboard className="h-4 w-4" />}
            {capturing ? 'Appuyez sur une touche ou bouton souris… (Échap pour annuler)' : 'Définir une nouvelle touche'}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-2">
          {PRESETS.map((preset) => {
            const active =
              preset.code === binding.code &&
              preset.ctrlKey === binding.ctrlKey &&
              preset.altKey === binding.altKey &&
              preset.mouseButton === binding.mouseButton;
            return (
              <button
                key={preset.code + String(preset.ctrlKey)}
                type="button"
                onClick={() => onChangeBinding(preset)}
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition-colors min-h-[40px] ${
                  active
                    ? 'border-[#FF4D2D] bg-[#FF4D2D]/10 text-[#FF4D2D]'
                    : 'border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-white/5'
                }`}
              >
                <span className="truncate">{formatKeybinding(preset)}</span>
                {active && <Check className="h-3.5 w-3.5 shrink-0 ml-1" />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-5 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Comportement du micro & Arrière-plan
          </h3>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Choisissez comment déclencher votre voix et maintenez la réception active hors de l’app.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 dark:bg-[#0C0E12]">
          <button
            type="button"
            onClick={() => onChangeTriggerMode('hold')}
            className={`rounded-lg py-2.5 px-3 text-xs sm:text-sm font-semibold transition-colors min-h-[44px] ${
              triggerMode === 'hold'
                ? 'bg-white dark:bg-[#1E2330] text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Maintenir pour parler
          </button>
          <button
            type="button"
            onClick={() => onChangeTriggerMode('toggle')}
            className={`rounded-lg py-2.5 px-3 text-xs sm:text-sm font-semibold transition-colors min-h-[44px] ${
              triggerMode === 'toggle'
                ? 'bg-white dark:bg-[#1E2330] text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Appuyer pour basculer (Main libre)
          </button>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-white/10">
          <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-slate-900 dark:text-white">
                Écoute en arrière-plan (Android / ChromeOS)
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Maintient le canal audio actif et écoute les boutons casque Bluetooth via MediaSession.
              </div>
            </div>
            <input
              type="checkbox"
              checked={backgroundKeepalive}
              onChange={(e) => onChangeBackgroundKeepalive(e.target.checked)}
              className="h-5 w-5 accent-[#FF4D2D] rounded cursor-pointer shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-slate-900 dark:text-white">
                Bip radio (« Roger Beep »)
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Signal sonore bref au début et à la fin de chaque transmission.
              </div>
            </div>
            <input
              type="checkbox"
              checked={rogerBeep}
              onChange={(e) => onChangeRogerBeep(e.target.checked)}
              className="h-5 w-5 accent-[#FF4D2D] rounded cursor-pointer shrink-0"
            />
          </label>

          <div className="pt-4">
            <div className="flex items-center justify-between text-sm font-medium text-slate-900 dark:text-white">
              <span>Volume de réception</span>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {Math.round(volume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => onChangeVolume(Number(e.target.value))}
              className="mt-2 w-full accent-[#FF4D2D] cursor-pointer"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
