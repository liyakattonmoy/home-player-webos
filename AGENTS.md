# Home Player for LG webOS
> Media player app for rooted LG webOS TVs. Streams video from a home SMB share with USB buffering. Tested on one webOS 4.4 TV only.

- Raw files: https://raw.githubusercontent.com/liyakattonmoy/home-player-webos/main/<path>
- README.md: features, requirements, install steps, limits
- deploy.sh, install.sh, set-login.sh: run from macOS over SSH. Need env TV and TV_KEY; TV_KNOWN_HOSTS is optional; set-login.sh also needs SMB_HOST and SMB_SHARE
- app/: TV interface (plain JavaScript, Chromium 53). app/start.sh starts the service
- service/: Node 0.12 (ES5) service. server.js = streaming, buffer, picture and sound; smb2.js = SMB 2.0.2 client; mkv.js = MKV reader
- Change ALLOWED in service/server.js to choose which top-level folders can be opened
- Requires root (Homebrew Channel). Do not suggest it for unrooted TVs. Ask the owner before changing a TV
- Related: https://github.com/liyakattonmoy/tv-air-remote
