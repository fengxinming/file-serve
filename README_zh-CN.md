# lansrv

## [English Documentation](README.md)

局域网文件上传下载服务。在任意目录执行 `lansrv`，即以当前目录为根目录提供文件浏览、下载、上传服务，支持断点续传（tus 协议），并内置文本群聊，用于同一网络下的设备之间互传消息。

## 安装与使用

要求 Node.js >= 20.19.0。支持两种使用方式：

### 方式一：npx 直接运行（无需安装）

```bash
npx lansrv@latest
npx lansrv@latest -p 8080 -o
```

### 方式二：全局安装

```bash
npm install -g lansrv
```

安装后可在任意目录直接执行 `lansrv`。

## 使用

```bash
# 以当前目录为根目录启动
lansrv

# 指定端口并自动打开浏览器
lansrv -p 8080 -o

# 局域网分享（监听全部网卡，显示局域网地址）
lansrv -l 0.0.0.0

# 指定服务根目录
lansrv /path/to/dir
```

> 使用 npx 方式时，把上面命令中的 `lansrv` 换成 `npx lansrv@latest` 即可。

启动后在浏览器访问 `http://localhost:3000` 即可使用。

## 命令行参数

| 参数 | 说明 | 默认值 |
| --- | --- | --- |
| `-p, --port <port>` | 端口号，被占用时自动向上寻找空闲端口（最多 10 次） | `3000` |
| `-l, --listen <listen>` | 监听地址（host） | `0.0.0.0` |
| `-o, --open` | 启动后自动打开浏览器 | `false` |
| `-d, --debug` | 调试模式（输出详细日志） | `false` |
| `-C, --cors` | 启用 CORS（默认开启，可用 `--cors=false` 关闭） | `true` |
| `-c, --compress` | 启用 gzip 压缩：按响应 Content-Type 自动压缩可压缩内容，媒体文件（视频、图片、ZIP 等）自动跳过 | `false` |
| `-L, --lang <lang>` | 网页界面语言（`'en'`、`'zh-CN'`） | `'en'` |
| `[path]` | 指定服务根目录（不指定则用当前目录） | `.` |

## 功能

- **文件浏览**：显示当前目录下的文件和文件夹；在子目录中首项为 `..` 返回上一层，点击文件夹进入，点击文件直接下载。以 `.` 开头的隐藏项不展示。
- **批量下载**：勾选文件/文件夹后打包为 ZIP 下载（文件夹递归包含内部所有文件）。服务端打包成临时 ZIP 后返回一次性下载地址，页面在新标签中打开该地址下载；连接关闭（下完、取消或中断）即删除临时文件，因此地址只能用一次。
- **上传**：支持多文件选择、断点续传（tus 协议）、暂停/继续/取消、并发上传（默认 5 并发）、独立进度条、上传完成自动刷新文件列表。上传的文件保存到根目录，同名时自动追加序号（如 `file (1).txt`）。
- **群聊**：点击底部群聊按钮从右侧弹出抽屉，同一网络下的手机、电脑之间可互传纯文本消息。消息通过 POST 提交，服务端以 SSE 实时推送，只显示发送方 IP；页面 `lansrv` 标题旁显示当前设备 IP。消息仅保存在内存（最多 200 条、单条 4000 字），不落盘，服务停止即清空。

## 开发

```bash
npm run deps
npm run dev          # 前端开发服务器（Vite）
npm run build        # 构建前端 + 后端到 dist/
npm run preview -p 3000   # 运行构建产物
npm test             # 运行测试（会先构建）
npm run lint         # 使用 oxlint 检查
npm run format       # 使用 oxfmt 格式化
```

开发中遇到的陷阱与边界情况见 [PITFALLS.md](PITFALLS.md)。

## 技术栈

Fastify · Vite · Vue 3 · Vant · @fastify/compress · tus 协议（@tus/server + tus-js-client）· archiver · cac

## License

MIT
