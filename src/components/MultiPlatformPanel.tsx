import React, { useState } from 'react';
import { Monitor, Smartphone, Laptop, Terminal, Check, Copy, ExternalLink } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface MultiPlatformPanelProps {
  onOpenPip: () => void;
  pipSupported: boolean;
}

export const MultiPlatformPanel: React.FC<MultiPlatformPanelProps> = ({
  onOpenPip,
  pipSupported,
}) => {
  const { isInstallable, isInstalled, install } = usePWAInstall();
  const [copiedCmd, setCopiedCmd] = useState(false);

  const releaseCommands = `git init -b main
git add .
git commit -m "feat: VoxLink PTT multi-plateforme"
git remote add origin https://github.com/Chichivvvv1/VoxORP.git
git push -u origin main
git tag v1.0.0 && git push origin v1.0.0`;

  const copyCommands = async () => {
    try {
      await navigator.clipboard.writeText(releaseCommands);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      // ignore
    }
  };

  const platforms = [
    {
      name: 'Samsung / Android',
      icon: Smartphone,
      format: 'PWA + APK Capacitor',
      details:
        'Installation directe depuis Chrome/Samsung Internet, service audio en arrière-plan, compatibilité boutons casque Bluetooth et APK généré par GitHub Actions.',
    },
    {
      name: 'ChromeOS',
      icon: Laptop,
      format: 'PWA Standalone + Fenêtre flottante',
      details:
        'Application installable dans le lanceur Chromebook avec widget flottant Picture-in-Picture par-dessus vos autres fenêtres.',
    },
    {
      name: 'Windows 10 / 11',
      icon: Monitor,
      format: 'Installateur .exe / Portable',
      details:
        'Client Desktop Electron avec raccourci clavier global actif même en plein écran dans un autre logiciel ou jeu.',
    },
    {
      name: 'Linux (AppImage / .deb)',
      icon: Terminal,
      format: '.AppImage & .deb (x64 / arm64)',
      details:
        'Paquet universel AppImage et paquet Debian/Ubuntu incluant icône barre système et raccourci PTT global.',
    },
    {
      name: 'macOS (Apple Silicon & Intel)',
      icon: Laptop,
      format: 'Image disque .dmg (Universal)',
      details:
        'Build natif Electron universel avec accès micro CoreAudio, barre de menu et mode fenêtre toujours au premier plan.',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Installation instantanée & Mode Flottant
            </h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Installez VoxLink maintenant sur cet appareil ou ouvrez la mini-fenêtre flottante pour parler tout en utilisant une autre application.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {pipSupported && (
              <button
                type="button"
                onClick={onOpenPip}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-white/15 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors min-h-[44px]"
              >
                <ExternalLink className="h-4 w-4" />
                Ouvrir mini-radio flottante
              </button>
            )}
            {isInstallable && !isInstalled && (
              <button
                type="button"
                onClick={() => void install()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#FF4D2D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#e54325] transition-colors min-h-[44px]"
              >
                Installer sur cet appareil
              </button>
            )}
            {isInstalled && (
              <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                Application installée en mode autonome
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {platforms.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.name}
              className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-5 flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 dark:bg-white/5 text-[#FF4D2D]">
                    <Icon className="h-5 w-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {item.name}
                    </h4>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {item.format}
                    </div>
                  </div>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {item.details}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Publication GitHub Releases (Windows, Linux, macOS, Android)
            </h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Le workflow <code className="font-mono text-xs">.github/workflows/release.yml</code> ainsi que les configs Electron et Capacitor sont déjà inclus dans le projet. Dès que vous créez votre dépôt public GitHub et poussez un tag <code className="font-mono text-xs">v1.0.0</code>, chaque exécutable est compilé et publié automatiquement dans Releases.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void copyCommands()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-white/15 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 min-h-[40px]"
          >
            {copiedCmd ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
            {copiedCmd ? 'Copié' : 'Copier les commandes'}
          </button>
        </div>
        <pre className="mt-4 overflow-x-auto rounded-xl bg-slate-950 p-4 font-mono text-xs text-slate-200 leading-relaxed">
          {releaseCommands}
        </pre>
      </div>
    </div>
  );
};
