# lansrv

## [中文文档](https://github.com/fengxinming/file-serve/blob/main/README_zh-CN.md)

A local network file upload and download service. Run `lansrv` in any directory to serve that directory as the root for file browsing, downloading, and uploading. Supports resumable uploads (tus protocol) and includes a built-in text chat for exchanging messages between devices on the same network.

## Installation and Usage

Requires Node.js >= 20.19.0. Two ways to use it:

### Option 1: Run directly with npx (no installation)

```bash
npx lansrv@latest
npx lansrv@latest -p 8080 -o
```

### Option 2: Global installation

```bash
npm install -g lansrv
```

After installation, you can run `lansrv` directly in any directory.

## Usage

```bash
# Start with current directory as root
lansrv

# Specify port and automatically open browser
lansrv -p 8080 -o

# Share on local network (listen on all interfaces, show local network addresses)
lansrv -l 0.0.0.0

# Specify server root directory
lansrv /path/to/dir
```

> When using npx, replace `lansrv` in the commands above with `npx lansrv@latest`.

After starting, visit `http://localhost:3000` in your browser to use.

## Command Line Options

| Option | Description | Default |
| --- | --- | --- |
| `-p, --port <port>` | Port number. Automatically searches for the next available port if occupied (up to 10 attempts) | `3000` |
| `-l, --listen <listen>` | Listen address (host) | `0.0.0.0` |
| `-o, --open` | Automatically open browser after starting | `false` |
| `-d, --debug` | Debug mode (output detailed logs) | `false` |
| `-C, --cors` | Enable CORS. Enabled by default; disable with `--cors=false` | `true` |
| `-c, --compress` | Enable gzip compression. Compressible responses are compressed automatically based on Content-Type; media files (video, images, ZIP, etc.) are skipped | `false` |
| `-L, --lang <lang>` | Set language (`'en'`, `'zh-CN'`) | `'en'` |
| `[path]` | Specify server root directory (defaults to current directory) | `.` |

## Features

- **File Browsing**: Display files and folders in the current directory. Inside a subdirectory, the first row is `..` to go up one level; click folders to enter them, click files to download directly. Hidden items (names starting with `.`) are not shown.
- **Batch Download**: Select files/folders and download them as a ZIP archive (folders recursively include all internal files). The server packs the selection into a temporary ZIP file and returns a one-time download URL, which opens in a new tab. The temporary ZIP is deleted as soon as the download connection closes (finished, cancelled, or interrupted), so the URL cannot be reused.
- **Upload**: Supports multi-file selection, resumable uploads (tus protocol), pause/resume/cancel, concurrent uploads (default: 5 concurrent), individual progress bars, and automatic refresh of file list after upload completion. Uploaded files are saved to the server root directory; name conflicts are resolved with a numeric suffix such as `file (1).txt`.
- **Chat**: Click the chat button in the footer to open a drawer on the right and exchange plain text between devices on the same network. Messages are submitted via POST and pushed in real time over SSE, showing only the sender's IP address; the current device's IP is shown next to the `lansrv` title. Messages are kept in memory only (up to 200 messages, 4000 characters each), never written to disk, and cleared when the server stops.

## Development

```bash
npm run deps
npm run dev          # Frontend development server (Vite)
npm run build        # Build frontend + backend to dist/
npm run preview -p 3000   # Run build output
npm test             # Run tests (builds first)
npm run lint         # Lint with oxlint
npm run format       # Format with oxfmt
```

See [PITFALLS.md](PITFALLS.md) for implementation pitfalls and edge cases encountered during development.

## Tech Stack

Fastify · Vite · Vue 3 · Vant · @fastify/compress · tus protocol (@tus/server + tus-js-client) · archiver · cac

## License

MIT