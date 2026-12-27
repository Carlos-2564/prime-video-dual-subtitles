# Prime Video 中英双语字幕

给 Prime Video 网页版加一层「英文 + 中文」双行字幕：不管视频里说的是英语、日语、韩语还是别的语言，插件都会读取 Prime Video 的原生字幕轨，实时翻译成英文和中文，叠在画面上同时显示。

![弹窗](docs/popup.png)

## 下载

当前版本：**v1.0.0**

- 最新版发布页：[GitHub Releases](https://github.com/Carlos-2564/prime-video-dual-subtitles/releases/latest)
- 直接下载安装包：[prime-video-dual-subtitles-v1.0.0.zip](https://github.com/Carlos-2564/prime-video-dual-subtitles/releases/download/v1.0.0/prime-video-dual-subtitles-v1.0.0.zip)
- 全部历史版本：[Releases 列表](https://github.com/Carlos-2564/prime-video-dual-subtitles/releases)

## 安装（Chrome / Edge）

1. 从上方链接下载 zip，解压到本地文件夹。
2. 打开 `chrome://extensions`（Edge 是 `edge://extensions`），打开右上角「开发者模式」。
3. 点「加载已解压的扩展程序」，选择解压后的文件夹（里面应能直接看到 `manifest.json`）。
4. 打开任意 Prime Video 视频页，装好即可用。

如果用的是本仓库源码而不是发布包，第 3 步请选择 **`src` 文件夹**（`manifest.json` 在 `src` 里）。

## 使用

1. 打开视频，先让 Prime Video 的原生字幕出现：按播放器里的 `C` 键，或点右下角字幕（CC）按钮，任选一种字幕语言。
2. 插件检测到字幕后会立刻开始翻译，并把原生字幕替换成两行：
   - 第一行（默认在上）：英文
   - 第二行：中文
3. 按 `Alt + B` 随时开关插件；点工具栏图标可改显示方式、上下顺序、字号、位置、翻译引擎，并查看当前状态。

> 原文就是英语时，英文行就是原文；原文是中文时，中文行就是原文。这两种情况只翻译另一行，不会把原文再翻一遍。

## 翻译引擎

设置页（或弹窗里的「翻译设置」）可以选三种引擎：

| 引擎 | 说明 |
| --- | --- |
| **Google 翻译**（默认） | 免费、无需配置，走 Google 网页翻译的免费端点，有网即用。适合先体验；长视频或要求稳定时建议换 API。 |
| **OpenAI 兼容** | 填 Base URL、Key、模型即可，支持 OpenAI / DeepSeek / 本地 Ollama 等兼容接口。质量最好。 |
| **DeepL** | 官方 API，质量好，需要 Key；免费版 Key 用 `api-free.deepl.com`，专业版用 `api.deepl.com`。 |

中文地区可选「简体（中国大陆）」「繁体（台湾）」「繁体（香港）」，英文行默认固定为英文。

> 提示：Key 保存在浏览器同步存储（`chrome.storage.sync`）里，以明文形式随你的 Google 账号同步，别在公用电脑上填 Key。

### 用本地 Ollama 翻译（免费、字幕不出本机）

适合不想把字幕发给云端、或没有 API Key 的情况。前提是本机内存至少 8GB（7B 模型建议 16GB）。

1. **装 Ollama**：去 <https://ollama.com/download> 下载安装（Windows 装完会自动在后台运行，托盘有图标）。
2. **拉一个翻译模型**（命令行）：
   ```powershell
   ollama pull qwen2.5:7b     # 中英质量好，约 4.7GB
   ollama pull qwen3:4b       # 更快更省内存，约 2.6GB
   ```
3. **确认接口通了**：
   ```powershell
   curl http://localhost:11434/v1/models
   ```
   能返回 JSON（模型列表）就说明本地服务正常。
4. **在扩展里填三项**（点扩展图标 → 翻译设置 → 引擎选「OpenAI 兼容」）：
   - 接口地址（Base URL）：`http://localhost:11434/v1`
   - API Key：留空即可（插件对 localhost 地址不要求 Key；填 `ollama` 也行）
   - 模型：填 `ollama list` 里看到的名字，例如 `qwen2.5:7b`
5. 点「测试翻译」，看到译文就成功了；回播放页按 `C` 打开字幕即可。

常见问题：

- **首次翻译慢**：模型第一次加载要 10–60 秒，之后 5 分钟内常驻内存，速度正常。插件对本地接口给了 60 秒超时。
- **报 CORS / 403**：极少数 Ollama 版本会拦扩展来源，设置系统环境变量 `OLLAMA_ORIGINS=chrome-extension://*` 后重启 Ollama。
- **报模型不存在**：模型名要和 `ollama list` 完全一致（带 `:7b` 这类 tag）。
- **端口不是 11434**：用 `OLLAMA_HOST=127.0.0.1:11435 ollama serve` 时会换端口，Base URL 相应改成 `http://127.0.0.1:11435/v1`。
- **内存不够/太慢**：换更小的 `qwen3:4b`、`llama3.2:3b`；效果要求高再回 DeepSeek/OpenAI 的官方接口。

## 工作原理

- 内容脚本轮询 Prime Video 播放器里的字幕节点（`.atvwebplayersdk-captions-text`），读取当前这句原文；
- 用 Chrome 自带的本地语言检测判断原文是英语、中文还是第三语言：英/中原文直接复用，德文、法文等拉丁字母语言不会被误当成英文，英文行一定是真正的英文翻译；
- 把原文发给后台 service worker，由它调用所选的翻译服务；
- 翻译结果按「原文 + 引擎 + 中文地区」缓存（最多 1500 条），重复出现的台词不重复请求；
- 插件把两行文字画在自己的覆盖层里，并在覆盖层有内容时隐藏原生字幕，避免字幕重叠；
- 新一句到达但译文还没回来时，先显示原文占位，译文到达后再替换成双行——不会出现整句空白或残留上一句。

## 已知限制

- **必须先有原生字幕轨**：Prime Video 上有些片源没有字幕轨道，或字幕尚未加载，插件无法凭空识别语音。请先按 `C` / CC 打开任意字幕语言。
- 只对 Prime Video 网页播放器生效（含嵌入 iframe 的播放器）；手机 App、电视端不适用。
- 硬编码在画面里的字幕（烧录字幕）无法处理。
- 字幕是**整句机器翻译**，口语、专有名词、歌词的准确度取决于引擎。
- Google 免费端点非官方接口，Google 调整后可能失效，此时切到 API 引擎即可。
- 叠层按「距离底部 %」定位，遇到 Prime 特殊播放器布局时可用设置里的位置滑块微调。

## 报错 “Could not establish connection. Receiving end does not exist.”

这是 Chrome 的扩展通讯错误，意思是页面里的内容脚本没找到后台 service worker。常见原因：

- **刚更新/重载过插件**，但正在播放的 Prime Video 页面没有刷新——旧页面里跑的还是旧版内容脚本；
- Chrome 回收了后台 service worker，在它被唤醒的瞬间连接失败（偶发）。

插件现在会在后台未就绪时自动重试两次；如果仍然失败，字幕上方会提示，按 `F5` 刷新 Prime Video 页面即可恢复。每次在 `chrome://extensions` 重载插件后，也建议顺手刷新一次视频页。

## 设置截图

![设置页](docs/options.png)

## 开发与测试

```powershell
# 单元 + 集成测试（需要本机安装 Chrome；无 Chrome 时自动跳过 UI 测试）
node tools\verify.mjs
node test\background.test.js
node test\dom.test.js
node test\ui.test.js

# 打包 zip 到 dist\
powershell -ExecutionPolicy Bypass -File tools\build.ps1
```

目录结构：

```
src/                 # 扩展本体（加载这个目录）
  manifest.json
  background.js      # 翻译请求、缓存
  shared/config.js   # 默认设置、缓存工具
  content/           # 字幕读取 + 覆盖层
  popup/             # 工具栏弹窗
  options/           # 设置页
test/                # 无浏览器依赖的 mock 测试
tools/               # 图标生成、打包
docs/                # 截图
```

## 隐私

字幕文本会发送给你选择的翻译服务（Google / OpenAI 兼容接口 / DeepL）用于翻译；插件不收集其他数据，也不把字幕上传到别处。
