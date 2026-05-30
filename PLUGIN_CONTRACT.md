# Video Editor Plugin Contract

A video plugin is a single `.json` manifest file that injects FFmpeg video filters
into the render pipeline at export time.

## Manifest Format

```json
{
  "name": "Warm Tones",
  "description": "Adds a warm color grade with slight vignette",
  "version": "1.0.0",
  "vf_filters": [
    "eq=contrast=1.05:saturation=1.15:gamma_r=1.05:gamma_b=0.95",
    "vignette=PI/4"
  ]
}
```

### Required Fields

| Field | Type | Description |
|---|---|---|
| `name` | string | Display name shown in the plugin slot |
| `vf_filters` | string[] | FFmpeg video filter expressions (passed to `-vf`) |

### Optional Fields

| Field | Type | Description |
|---|---|---|
| `description` | string | One-line description shown in the slot |
| `version` | string | Semver string, e.g. `"1.0.0"` |

## How Plugins Are Applied

When you export a video, each assigned plugin's `vf_filters` are appended to the
FFmpeg video filter chain in slot order (Slot 1 first, Slot 6 last).

Example with two plugins:
```
-vf "scale=1920:1080,...,eq=contrast=1.05:saturation=1.15,vignette=PI/4"
```

## Building a Plugin with the IDE Agent

1. Open the IDE tab
2. In the Agent prompt, type:
   > Write a video plugin that adds a cinematic teal-orange color grade

The agent will generate a valid manifest JSON. Save it as `my_plugin.json` and
import it via **Plugins → Slot N → + Assign plugin**.

## Plugin Import/Export

- **Import**: Plugins tab → Slot N → `+ Assign plugin…` → pick your `.json` file
- **Remove**: Click `×` on an assigned slot (does not delete the file)
- **Share**: Copy your `.json` file and send it — the recipient imports it the same way

## Safety

Plugin FFmpeg filters run in the same process as the main export. Invalid filter
strings cause FFmpeg to report an error; the app surfaces this as an export failure.
Plugins cannot access the network, delete source files, or execute code outside
the FFmpeg filter sandbox.
