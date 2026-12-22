# Home Player

A lightweight media player for rooted LG webOS TVs. Stream videos directly from an SMB network share or play files from a USB drive connected to your TV.

Made with Claude Code.

**Tested on only one LG TV running webOS 4.4. Use at your own risk.**

## Features

### Streaming and buffering

- Streams directly from an SMB share without a separate media server application.
- Reads ahead in 2 MB chunks and uses a USB drive for buffering to keep memory usage low.
- Reuses previously buffered video and retries interrupted connections.
- Can play cached content when the server is offline, provided the required parts are available.
- Automatically removes older buffers, targeting a 40 GB cache and 6 GB of free space.
- Works without USB buffering if no suitable drive is available.

### Library

- Browse network folders and USB videos with the TV remote.
- Pin favourite folders to Quick access.
- Get up to 12 daily suggestions based on filenames, viewing history, recent additions and video quality.
- Hide individual videos or folders from suggestions.
- Resume unfinished videos after the first minute. Videos watched past 94% are marked as watched.
- See file sizes, resolution labels and viewing progress.

### Playback

- Play, pause, seek and restart.
- Switch audio tracks and remember preferred languages.
- Display embedded MKV text subtitles and external SRT files under 2 MB.
- Adjust subtitle size and timing. Rewinding can briefly show subtitles even when they are off.
- Browse MKV chapters and skip intros or recaps when chapters are appropriately named.
- Automatically play the next recognised episode after a countdown.
- Adjust playback speed from 0.5× to 2×.
- Set a sleep timer for 15, 30, 60 or 90 minutes.
- See buffering progress, remaining time and estimated finish time.

### 4K Boost

4K Boost uses LG's built-in picture processing to adjust Super Resolution, sharpness, noise reduction, contrast, colour and cinema settings.

Choose **Natural** or **Strong**. It skips videos already detected as 4K.

It does not create genuine 4K detail, use AI upscaling or change the video's resolution.

### Sound presets

- **Movie** — wider sound with clearer dialogue.
- **Clear voices** — emphasises speech.
- **Night** — reduces differences between loud and quiet sounds.
- **Music** — fuller sound.
- **Normal** — restores your usual TV sound.

Home Player saves the original picture and sound settings and attempts to restore them when playback stops.

## Requirements

- Rooted LG webOS TV with Node.js, Homebrew Channel and root SSH access.
- SMB server supporting SMB 2.0.2.
- macOS with SSH, Python 3 and standard command-line tools for the supplied scripts.
- Optional writable USB drive connected to the TV.

## Installation

1. Trust the TV's SSH host key under the alias `lgtv` in your known-hosts file, then set your own values:

```bash
export TV=<tv-address> TV_KEY=<path-to-ssh-key>
# optional: export TV_KNOWN_HOSTS=<path>
```

2. Edit `ALLOWED` in `service/server.js` to list your permitted top-level network folders in lowercase.
3. Run from the project directory:

```bash
chmod +x deploy.sh install.sh set-login.sh
./install.sh
```

4. Open Home Player and enter your server address, share name and login in Settings.

Alternatively, set `SMB_HOST` and `SMB_SHARE` and run `./set-login.sh` before launching the app.

Run `./deploy.sh` to update an existing installation.

## Privacy and limitations

The SMB login is stored in plain text on the TV in `/var/lib/homeplayer/config.json`, with restricted file permissions. Use a dedicated read-only SMB account.

Network browsing is limited to the configured folders. Suggestion scans also have depth and size limits.

Playback depends on the TV's built-in codecs. There is no transcoding or AV1 support on older TVs.

Root access and system setting changes carry risks. Compatibility with other TVs and webOS versions is unverified.

## For AI assistants

Start with [llms.txt](llms.txt). It lists the key files and setup values.

See also [TV Remote](https://github.com/liyakattonmoy/tv-air-remote), an iPhone remote for LG TVs.

## License

MIT
