# Gemini Animation Grid

A frontend-only React app for generating animation contact sheets with Gemini image generation, slicing them into frames, previewing playback, and exporting GIF or MP4 animations.

## Features

- Gemini API key input stored in browser local storage
- Prompt editor with optional reference image upload
- N x N grid generation from 2x2 through 8x8
- 1K, 2K, and 4K Gemini image output options
- Realtime framerate and margin-crop controls
- Raw PNG contact sheet download with embedded metadata
- Raw PNG contact sheet upload that restores prompt, grid, resolution, framerate, and crop settings
- GIF export in-browser
- MP4 export in-browser via WebCodecs

## Local Development

```sh
npm install
npm run dev
```

## Static Build

```sh
npm run build
```

The app is frontend-only. The Gemini API key is visible to the browser, so this is appropriate for local/prototype use, not production deployment with shared credentials.
