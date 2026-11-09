
# Checkbox Style Menu

[![Latest release](https://img.shields.io/github/v/release/ReticentEclectic/checkbox-style-menu)](https://github.com/ReticentEclectic/checkbox-style-menu/releases/latest) [![Downloads](https://img.shields.io/github/downloads/ReticentEclectic/checkbox-style-menu/total)](https://github.com/ReticentEclectic/checkbox-style-menu/releases) [![License](https://img.shields.io/github/license/ReticentEclectic/checkbox-style-menu)](LICENSE) ![Obsidian](https://img.shields.io/badge/Obsidian-%3E%3D1.4.4-7C3AED) [![Build](https://img.shields.io/github/actions/workflow/status/ReticentEclectic/checkbox-style-menu/release.yml)](https://github.com/ReticentEclectic/checkbox-style-menu/actions) [![Stars](https://img.shields.io/github/stars/ReticentEclectic/checkbox-style-menu?style=social)](https://github.com/ReticentEclectic/checkbox-style-menu/stargazers) [![Open issues](https://img.shields.io/github/issues/ReticentEclectic/checkbox-style-menu)](https://github.com/ReticentEclectic/checkbox-style-menu/issues) [![Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20me-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/ReticentEclectic)

Provides an intuitive menu for quickly changing checkbox styles in [Obsidian](https://obsidian.md)

![Style Change Demo](https://github.com/user-attachments/assets/99900dee-997c-443f-a554-283395572d46)

## Features

- **Quick Style Selection**: Long-press a checkbox to open a style menu
- **Custom Click Cycle**: Optionally replace the default unchecked ↔ checked toggle with your own custom sequence of checkbox states
- **22 Checkbox Styles**: Supports all 22 checkbox styles of [Minimal](https://github.com/kepano/obsidian-minimal) and [Things](https://github.com/colineckert/obsidian-things)
- **Customizable**: Choose which styles appear in your menu
- **Theme Compatible**: Matches any theme or custom CSS
- **Cross-Platform**: Works seamlessly on desktop and mobile devices
- **Touch-Optimized**: Mobile-friendly with haptic feedback and optimized touch interactions

## Available Checkbox Styles

### Basic

- `[ ]` To-do
- `[/]` Incomplete
- `[x]` Done
- `[-]` Cancelled
- `[>]` Forwarded
- `[<]` Scheduling

### Extra

- `[?]` Question
- `[!]` Important
- `[*]` Star
- `["]` Quote
- `[l]` Location
- `[b]` Bookmark
- `[i]` Information
- `[S]` Savings
- `[I]` Idea
- `[p]` Pro
- `[c]` Con
- `[f]` Fire
- `[k]` Key
- `[w]` Win
- `[u]` Up
- `[d]` Down

### Theme Adaptive

![Theme Demo](https://github.com/user-attachments/assets/8169c7c3-5337-4e59-a391-4910fbf303bd)

## Installation

### From Obsidian Community Plugins (Recommended)

1. Open **Settings → Community Plugins**
2. Click **Browse** and search for **"Checkbox Style Menu"**
3. Click **Install**, then **Enable**

### Manual Installation

1. Download the latest release from GitHub
4. Extract to `YourVaultFolder/.obsidian/plugins/checkbox-style-menu/`
5. Reload Obsidian and enable in Community Plugins

## Usage

### Triggering the Menu

Choose your preferred method in settings:

- **Long-press** (default): Hold a checkbox for a moment
- **Right-click**: Right-click a checkbox to open the menu
- **Hotkey**: Assign a custom keyboard shortcut in **Settings → Hotkeys**

Long-press and right-click work in Live Preview and Reading mode. The hotkey works while editing.

### Cycling Without the Menu

The **Cycle checkbox status** command works like Obsidian's built-in **Toggle checkbox status**, but follows your [custom checkbox cycle](#custom-checkbox-cycle) when it's enabled. Bind it in **Settings → Hotkeys** for keyboard-only use.

- **On a checkbox:** advances it to the next state in place, with no menu. Without a custom cycle, it toggles between unchecked and checked
- **On a list item or plain line:** creates a checkbox (`- text` → `- [ ] text`, `text` → `- [ ] text`)

### Desktop

1. **Long-press** a checkbox
2. A menu will appear showing your enabled checkbox styles
3. **Click** on any style to apply it to the checkbox

### Mobile

1. **Long-press** a checkbox
2. A scrollable horizontal menu appears above or below the checkbox
3. **Tap** any style to apply it

## Configuration

Access plugin settings through: **Settings → Community Plugins → Checkbox Style Menu**

### Available Options

- **Long Press Duration (Desktop)**: Adjust how long to hold before the menu appears (100-1000ms)
- **Long Press Duration (Mobile)**: Separate timing for mobile devices (200-1500ms)
- **Enable Haptic Feedback**: Toggle vibration feedback on mobile devices
- **Style Selection**: Choose which checkbox styles appear in your menu

### Customizing Your Menu

You can enable/disable any of the 22 available checkbox styles:

1. Go to plugin settings
2. Under "Choose which styles to show in the menu"
3. Toggle individual styles on/off
4. Only enabled styles will appear in the selection menu

## Custom Checkbox Cycle

By default, clicking a checkbox toggles between unchecked (`[ ]`) and checked (`[x]`). You can override this with your own custom sequence of states instead.

### Enabling a Custom Cycle

1. Go to plugin settings and toggle on **Custom checkbox cycle**
2. Tap any state in the cycle to reassign it
3. Tap **+ Add** to add another state (a state can only appear once in the cycle)
4. Once the cycle has 3 or more states, a remove (×) button appears on each one to remove it

Clicking a checkbox now steps through your states in order, wrapping back to the first state after the last.

The custom click cycle applies in Live Preview and Reading mode.

## Compatibility

- **Obsidian Version**: Requires Obsidian 1.13.0 or later
- **Platforms**: Desktop and Mobile
- **Note Types**: Works with any note containing markdown checkboxes
- **Modes**: Supports Live Preview and Reading mode in ordinary Markdown notes. The hotkey requires an editor cursor. Embedded notes and other plugins' task views are not supported.
- **Requires Compatible Theme:** Any theme that adds checkbox styles (e.g. [Minimal](https://github.com/kepano/obsidian-minimal) or [Things](https://github.com/colineckert/obsidian-things))

## Third-Party Plugin Compatibility

### Tasks Plugin Integration

Optional integration with the [Tasks](https://github.com/obsidian-tasks-group/obsidian-tasks) plugin. When enabled, Tasks can add done dates when you mark checkboxes as *complete* using the Checkbox Style Menu.

#### Enabling Tasks Integration

1. Install and enable the Tasks plugin
2. Open **Settings → Community Plugins → Checkbox Style Menu**
3. Expand the **Advanced** section
4. Toggle on **Enable Tasks plugin integration**

#### Known Limitations

- **Cancelled → Complete**
	Changing from `[-]` (cancelled) → `[x]` (complete) will not trigger a done date. This is because this transition is not part of Tasks’ normal completion workflow. To add a done date, Tasks expects the sequence `[-]` → `[ ]` → `[x]`.

- **Complete → Custom State**
	Changing from `[x]` (completed) → `any custom checkbox style` (such as `[!]`, `[?]`, or `[>]`) will not remove the done date. This is because Tasks expects the sequence `[x]` → `[ ]` to remove it.

All other transitions (such as `[ ]` → `[x]`, `[!]` → `[x]`, or `[x]` → `[ ]`) work seamlessly with Tasks' done date feature.

**Note:** The **Set done date on every completed task** feature must be enabled in Tasks' settings for this integration to work.

## Troubleshooting

### Menu Not Working

- Check that you're long-pressing (not just clicking) a checkbox
- Ensure you have a compatible theme enabled 
- Verify the long-press duration in settings matches your preference

### Mobile Issues

- Make sure you're not scrolling while trying to long-press
- Make sure you're not missing the checkbox (they can be small on mobile)

## Contributing

If you would like to contribute, please feel free to:

- Report bugs or request features via [GitHub Issues](https://github.com/ReticentEclectic/checkbox-style-menu/issues)
- Submit pull requests with improvements

## Privacy & Data

All operations are performed locally. No user data is collected, stored, or transmitted at any point.

## License

This project is licensed under the [0BSD License](LICENSE) - you are free to use it however you'd like.

## Author

Developed by ReticentEclectic.

## Support

If this plugin made your life easier and you’d like to say thanks, consider buying me a coffee: [Ko-fi](https://ko-fi.com/ReticentEclectic).

## Disclaimer

This plugin has been primarily developed and tested on macOS and iOS. While it's designed to work across all platforms and themes, it is not thoroughly tested across all operating systems and use cases.
