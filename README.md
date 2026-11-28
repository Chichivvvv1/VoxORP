# VoxLink PTT

Talkie-walkie temps réel multi-plateforme (Samsung Android, ChromeOS, Windows, Linux, macOS) avec touche Push-to-Talk personnalisable, widget flottant et écoute en arrière-plan.

## Fonctionnalités incluses

- **Audio temps réel faible latence** via WebSockets (`ws`) et Web Audio PCM 16 kHz avec contrôle de prise de parole par canal et historique réécoutable (`.wav`).
- **Touche PTT personnalisable** : clavier (ex. `F9`, `Verr. Maj`, `Ctrl + Alt + V`, `Espace`), bouton latéral souris, mode *Maintenir* ou *Main libre (Basculer)*, et boutons casque Bluetooth (`MediaSession`).
- **Utilisation par-dessus d’autres apps** :
  - **Windows / macOS / Linux** : client Desktop Electron (`electron/main.cjs`) avec `globalShortcut` système (actif même fenêtre réduite ou dans un jeu/autre app) et icône barre système.
  - **ChromeOS & navigateurs Desktop** : mode **Widget flottant** (Document Picture-in-Picture) + **PWA installable**.
  - **Samsung / Android** : **PWA installable** + configuration **Capacitor Android** (`capacitor.config.ts`) avec permissions `FOREGROUND_SERVICE_MICROPHONE` et `WAKE_LOCK`.

## Démarrage local

```bash
npm install
npm run dev
```

## Releases automatiques GitHub (1 fichier par plateforme)

À chaque push sur `main`, GitHub Actions compile et publie automatiquement dans **GitHub Releases** :
- **Windows** : `VoxLink-Windows-Setup.exe`
- **macOS** (Intel & Apple Silicon) : `VoxLink-macOS-Universal.zip`
- **Linux** (toutes distributions) : `VoxLink-Linux.AppImage`
- **Samsung / Android** : `VoxLink-Android-Samsung.apk`

Pour déclencher la première release après avoir créé votre dépôt public GitHub :

```bash
git init -b main
git add .
git commit -m "feat: VoxLink PTT multi-plateforme"
git remote add origin https://github.com/Chichivvvv1/VoxORP.git
git push -u origin main
git tag v1.0.0
git push origin v1.0.0
```
