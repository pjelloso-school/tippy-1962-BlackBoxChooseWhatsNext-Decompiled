# Choose What's Next

A mobile-first camera experience that turns a box or dark target in view into an interactive scene. Choose a visual world, take a photo or record a video, then preview and save or share the result.

## Features

- Live camera preview with front/rear camera switching.
- Photo and video capture, with an optional 3- or 5-second countdown.
- Five scene choices: Space, Celestial & Paskong Pinoy, Winter Wonderland, Magical, and Forest.
- Animated overlays, sound effects, and motion-based interactions.
- Capture preview with retake, save, and share actions.
- Web app built with Vite and an Android app wrapper powered by Capacitor.

## Run in a browser

Install [Node.js](https://nodejs.org/) and npm, then from the project root run:

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite and allow camera access when prompted. Camera APIs require a secure context: `localhost` works for local development; when opening the app from another device, use HTTPS.

To create and preview a production web build:

```sh
npm run build
npm run preview
```

The production files are written to `dist/`.

## Build for Android

Install Node.js/npm, Android Studio with the Android SDK, and a JDK supported by the included Gradle wrapper. From the project root, build the web bundle and sync it into the Android project:

```sh
npm ci
npm run build
npx cap sync android
```

Then either open the `android/` directory in Android Studio and build or run the Gradle wrapper from PowerShell:

```powershell
.\android\gradlew.bat assembleDebug
```

The debug APK is created at `android\app\build\outputs\apk\debug\app-debug.apk`. The Android app requests camera access; grant the permission on the device when prompted. After changing web code, run `npm run build` and `npx cap sync android` again before rebuilding the Android app.

## Project layout

```text
index.html                 App markup
src/main.js                Camera, scenes, capture, and interaction logic
src/styles/app.css         App styles
public/assets/aliens/      Character images
public/assets/worlds/      Scene background images
android/                   Native Android project (Capacitor)
```

## Tech stack

- JavaScript, HTML, and CSS
- Vite
- Capacitor 9 (Android)

The Android application ID is `com.choosethatsnext.app`.

## Source snapshot downloads

The standalone HTML snapshots and audit report are available from the [Downloads release](https://github.com/pjelloso-school/tippy-1962-BlackBoxChooseWhatsNext-Decompiled/releases/tag/downloads-v1).

A pre-compiled Android APK is available under [Releases](https://github.com/pjelloso-school/tippy-1962-BlackBoxChooseWhatsNext-Decompiled/releases/tag/downloads-v1) as `pre-compiledTIPslop.apk`.

## AI contribution transparency

This repository includes contributions from [@junie-agent](https://github.com/junie-agent), JetBrains' AI coding agent. @junie-agent's contribution to this README update is recorded in the commit's `Co-authored-by` metadata.
