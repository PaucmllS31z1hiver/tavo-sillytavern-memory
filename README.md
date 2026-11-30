# Tavo Memory for SillyTavern

An independent SillyTavern extension for automatic chat summaries and per-chat memory injection.

## Features

- Creates a small summary after a configurable number of chat messages.
- Rolls several small summaries into a large summary.
- Stores summaries in the active chat metadata and injects them into future model prompts.
- Supports an independent OpenAI-compatible API endpoint, model discovery, and connection testing.
- Keeps original chat messages unchanged and in the prompt.

## Install

In SillyTavern, use Extensions, then Install extension, and paste:

`https://github.com/PaucmllS31z1hiver/tavo-sillytavern-memory`

For manual installation, place this folder under `data/<user>/extensions/tavo-sillytavern-memory`, restart SillyTavern, and enable the extension.

Open Extensions settings, enter an OpenAI-compatible API URL, API key, and model. The model list button calls the endpoint's `/models` route. The connection test sends a short chat completion request.

If the provider does not allow browser requests from the SillyTavern origin, enable SillyTavern's CORS proxy. The extension tries the direct endpoint first and uses the SillyTavern proxy after a browser network failure.

## Defaults

- 30 messages per small summary.
- 5 small summaries per large summary.
- Memory is stored per chat. Summarized source messages remain unchanged and continue to be sent to the model.

## Development

The extension has no runtime npm dependencies. Run `npm test` with Node.js 18 or newer.
