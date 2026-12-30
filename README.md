# ProtonCloud — Cross-Platform Local Network-Cloud for Steam Proton Prefixes

**ProtonCloud** is a self-contained, cross-platform (**Linux / Steam Deck**, **macOS**, **Windows**) local network-cloud for backing up, restoring, syncing, and transferring full Steam Proton prefixes (`compatdata/<appid>`).

It is designed for games run through Steam/Proton that do not support Steam's native Cloud Sync—especially **non-Steam / external shortcuts** and **older Steam titles**.

## Key Features

- **Automatic Steam `compatdata` Detection**: Scans Steam's `libraryfolders.vdf`, `appmanifest_*.acf`, and binary `userdata/*/config/shortcuts.vdf` across Linux (Native, Flatpak, Snap, Steam Deck), macOS, and Windows—plus manual custom prefix container folders.
- **Native Steam Cloud Sync Classifier**:
  1. Non-Steam shortcuts (`shortcuts.vdf`) are automatically flagged **No Steam Cloud**.
  2. Local Steam `userdata/*/<appid>/remotecache.vdf` detects active Steam Cloud **100% offline**.
  3. Optional Steam Storefront API lookup (cached locally for 30 days) verifies Steam Cloud support (Category `23`) and resolves cover art/titles for uninstalled prefixes.
- **Full Prefix Cross-Platform Fidelity**: Streams full `compatdata/<appid>` trees into POSIX PAX `.tar.gz` archives (`follow: false`) with SHA-256 verification. Symlinks (`dosdevices/c: -> ../drive_c`, `z: -> /`), case-sensitive paths, and NTFS-illegal colons stay 100% intact even when hosted on a **macOS Tahoe** or **Windows** Hub.
- **LAN Hub / Agent Architecture**: Run the exact same Node.js app in **Combined**, **Hub Server**, or **Sender Agent** mode with optional mDNS LAN auto-discovery, `X-Hub-Token` pairing security, versioned snapshots, retention pruning, and pre-restore `.pre-restore` safety backups.
- **On-Demand + Auto-Watch & Scheduled Sync**: Back up selectively on demand, enable debounced Auto-Watch for selected prefixes (waits for a quiet window after game saves finish), or schedule periodic syncs.
- **Portable Export / Import Packages (`.pcloud.tar`)**: Bundle selected games (latest or full snapshot history) into a single `.pcloud.tar` package with manifest + SHA-256 verification, and import it into any other ProtonCloud instance.

## Quick Start

Requires **Node.js 20+** (tested on Node.js v26.15.0 on macOS, Linux, and Windows). Zero native C++ build dependencies.

```bash
cd proton-cloud
npm install
npm run build
npm start
```

Open [http://localhost:4780](http://localhost:4780) in your browser.

### Try It Immediately with Demo Prefixes (Great on macOS / Windows)

```bash
npm run seed-demo
```

This creates a realistic mock Steam library at `proton-cloud/.demo-steam/` (with `libraryfolders.vdf`, `appmanifest_*.acf`, `remotecache.vdf`, binary `shortcuts.vdf`, and full `compatdata` prefixes with symlinks). Add that folder via **My Prefixes -> Add Folder** to test scanning, filtering, backup, restore, and package export/import!

## LAN Pairing Guide (e.g., Linux / Steam Deck -> MacOS Tahoe)

1. **On your Hub machine (e.g., MacBook Pro / NAS / Windows PC)**:
   - Run `npm start`.
   - Open **Network & Settings**, choose **Hub Server Only** (or **Combined**), and copy the **LAN Hub URL** (e.g., `http://192.168.1.42:4780`) and **Hub Pairing Token**.
2. **On your Sender machine (e.g., Linux Desktop / Steam Deck)**:
   - Run `npm start` and open `http://localhost:4780`.
   - Go to **Network & Settings** -> **Sender Agent Only** (or check *Push to a remote Hub*).
   - Click **Scan LAN for Hubs** (mDNS) or paste the Hub URL + Pairing Token, click **Test Connection**, and **Save Settings**.
   - Go to **My Prefixes**, click **Select All Without Cloud** (or pick individual games), and click **Back Up Selected**!

## Scripts

- `npm run dev` — Start backend (`tsx watch`) + Vite HMR dev server (`http://localhost:5174`)
- `npm run build` — Compile server TypeScript and production React bundle
- `npm start` — Run production server + UI on port `4780` (override with `PORT=xxxx`)
- `npm test` — Run full Vitest automated test suite
- `npm run seed-demo` — Create mock Steam library + Proton prefixes in `.demo-steam/`
