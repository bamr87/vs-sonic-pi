# Local Sonic Pi from source (Podman)

> Build Sonic Pi 5 from source in a Podman container and let the extension start its server through `sonicpi.daemonCommand`, with audio going straight to the host's PipeWire — made for SteamOS and Flatpak VS Code, and usable on any Linux host with Podman and PipeWire.

## Why a container

On SteamOS the root filesystem is read-only and there is no compiler, so Sonic Pi cannot be built on the host. [`scripts/local-sonic-pi/Containerfile`](../scripts/local-sonic-pi/Containerfile) is a Debian 13 image holding only the toolchain and libraries — the package list is Sonic Pi v5.0.0's `packaging/debian/control` Build-Depends, plus the PipeWire headers that make SuperSonic compile its native PipeWire backend. The Sonic Pi source tree stays on the host (default `~/.local/opt/sonic-pi`) and is bind-mounted into the container at the same absolute path, so the build lands on the host and every path means the same thing inside and outside.

A VS Code installed as a Flatpak cannot run `daemon.rb` itself either: it is sandboxed and has no Ruby. The launcher [`scripts/local-sonic-pi/sonic-pi-local`](../scripts/local-sonic-pi/sonic-pi-local) notices the sandbox and re-runs itself on the host with `flatpak-spawn --host`, so the same command works from a terminal and from the extension.

## Requirements

- Podman (rootless is fine) and a running PipeWire session — SteamOS has both.
- About 2 GB for the image and 3 GB for the source and build, and network access while building (CMake and Cargo fetch some dependencies).

## Build

```bash
scripts/local-sonic-pi/sonic-pi-local build
```

This clones Sonic Pi `v5.0.0` into `~/.local/opt/sonic-pi` (with the SuperSonic submodule) if it is not there yet, builds the image if it is missing, then runs upstream's `app/linux-build-all.sh` in the container with every CPU core. Set `SONIC_PI_SRC` or `SONIC_PI_REF` to build elsewhere or another tag. The Qt GUI is built too, because upstream's build always configures it, but the extension only needs the server.

## Connect the extension

Add one setting to your **user** settings (the setting is machine-scoped, so a workspace cannot set it):

```json
{
  "sonicpi.daemonCommand": ["/home/you/path/to/vs-sonic-pi/scripts/local-sonic-pi/sonic-pi-local", "daemon"]
}
```

Then open a `.spi` file (auto-connect) or run **Sonic Pi: Connect**. The extension runs the command, reads the daemon's port line from its output and connects with the daemon's token, exactly as it does when it starts `daemon.rb` itself. **Sonic Pi: Restart Daemon**, disconnecting and closing VS Code all shut the daemon down with `/daemon/exit`, and the container is removed when it exits.

```
VS Code (Flatpak) ─ spawn ─▶ sonic-pi-local daemon ─ flatpak-spawn --host ─▶ podman run --network host
                                                                              └─ ruby daemon.rb ─▶ spider + SuperSonic ─▶ PipeWire ─▶ speakers
          ◀──────────── port line on stdout · OSC over 127.0.0.1 (ping, run, stop, keep-alive) ────────────▶
```

## What the launcher mounts

| Host | Container | Why |
| --- | --- | --- |
| `~/.local/opt/sonic-pi` | same path | the source and build tree |
| `~/.sonic-pi` | same path | Sonic Pi's logs, settings and recordings persist |
| `$XDG_RUNTIME_DIR/pipewire-0` | same path | audio to the host's PipeWire |
| `~/.cache/sonic-pi-local/home` | `$HOME` | scratch home for Cargo and gem caches |

The container uses the host network (Sonic Pi's processes talk UDP on loopback) and `--userns keep-id`, so everything it writes is owned by you.

## Troubleshooting

- **Logs:** `~/.sonic-pi/log/daemon.log`, `spider.log` and the SuperSonic logs next to them.
- **Audio device or buffer size:** `~/.sonic-pi/config/v5-audio-settings.toml` (for PipeWire, `linux_pipewire_buffsize` and `linux_pipewire_samplerate` set the quantum).
- **A shell in the same environment:** `scripts/local-sonic-pi/sonic-pi-local shell`.
- **Rebuild the image** after editing the Containerfile: `scripts/local-sonic-pi/sonic-pi-local image`.

## Sonic Pi 4 and 5

Sonic Pi 5 replaced scsynth and the Tau (Erlang/Elixir) server with the SuperSonic engine, and its daemon prints a 6-value port line (`daemon gui-listen gui-send scsynth osc-cues token`) instead of Sonic Pi 4's 8 values. The extension accepts both; see [08-daemon-spawner.md](08-daemon-spawner.md). The Codespaces devcontainer still builds with Sonic Pi 4-era dependencies ([10-codespaces-support.md](10-codespaces-support.md)).
