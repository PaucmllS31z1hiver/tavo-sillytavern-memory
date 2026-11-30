# Tavo Memory for SillyTavern

An independent SillyTavern extension for visible, editable chat summaries and per-chat memory injection.

## Features

- Creates one visible small summary after a configurable number of chat messages. Large summaries are not used.
- Shows the summaries in a draggable floating panel with message ranges, edit/delete controls, and progress.
- Backfills old chats in sequential chunks of up to 200 messages, with pause/resume support.
- Stores summaries in the active chat metadata and injects them into future model prompts.
- Supports a configurable summary prompt and character limit.
- Supports an independent OpenAI-compatible API endpoint, model discovery, and connection testing.
- Keeps original chat messages unchanged and in the prompt.

## Install

In SillyTavern, use Extensions, then Install extension, and paste:

`https://github.com/PaucmllS31z1hiver/tavo-sillytavern-memory`

For manual installation, place this folder under `data/<user>/extensions/tavo-sillytavern-memory`, restart SillyTavern, and enable the extension.

Open the floating memory panel's gear button, enter an OpenAI-compatible API URL, API key, and model, then save the fields by leaving them. The model list button calls the endpoint's `/models` route. The connection test sends a short chat completion request and displays the selected model and its reply.

If the provider does not allow browser requests from the SillyTavern origin, enable SillyTavern's CORS proxy. The extension tries the direct endpoint first and uses the SillyTavern proxy after a browser network failure.

## Defaults

- 30 messages per small summary.
- 240 Chinese characters maximum per small summary.
- Existing chat history is summarized only after the user starts backfill. Backfill processes up to 200 messages per chunk.
- Memory is stored per chat. Summarized source messages remain unchanged and continue to be sent to the model.

## Development

The extension has no runtime npm dependencies. Run `npm test` with Node.js 18 or newer.
