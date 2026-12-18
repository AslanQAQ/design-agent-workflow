# Axure RP 11 文件工作流 0.3.2

可以读取已有 RP 11 工程、查找元件、另存改字、复制页面和比较结构。先用普通页面的小副本测试。暂不承诺支持 RP 8、复杂交互或跨版本编辑。

## 准备文件接口

使用 Node.js 22 或更高版本。进入本目录，在新解压的副本中准备依赖。以下命令会从第三方项目和 npm 下载代码，请先核对来源。已有依赖目录时另选干净目录，避免覆盖自己的改动。

```text
git clone https://github.com/LilZeeCN/zee-rp.git vendor/zee-rp
git -C vendor/zee-rp checkout --detach 473761e6a08f051e1666944db690332ef27a6038
npm ci --ignore-scripts --no-audit --no-fund
node src/cli.mjs get_workflow
```

RP 解析和写入依赖 [zee-rp 指定提交](https://github.com/LilZeeCN/zee-rp/tree/473761e6a08f051e1666944db690332ef27a6038)，请保留其 MIT 声明。若手动下载该版本，请让 `vendor/zee-rp/scripts/rp-read.mjs` 直接存在。MCP 服务另依赖 `@modelcontextprotocol/sdk`，版本由本目录的锁文件记录。命令行读取流程可在放好 zee-rp 后单独试用。

## 明确允许处理的文件夹

1. 准备一个独立的本机目录，里面只放有权测试的副本。不要选择整个磁盘、个人主目录、链接或软件目录。
2. 在插件目录把 `settings.example.json` 复制为 `settings.json`。示例中的 `D:/RP-Demo` 要换成你的真实绝对目录，使用正斜杠。此文件只留在本机。

```json
{
  "projects": {
    "demo": { "root": "D:/RP-Demo" }
  },
  "nativeDependencies": {}
}
```

3. 客户端的工作目录设为本插件目录，启动命令为 `node src/server.mjs`。修改配置后重启此服务。先读 `get_workflow`，再让它用下面的参数调用 `inspect_document`。请把文件名换成自己放在目录里的文件名。

```json
{ "project": "demo", "file": "sample.rp" }
```

返回页数、结构和文件校验值后，选择唯一页面，用 `duplicate_page` 另存，提供 `project`、`file`、刚返回的 `expectedSha256`、原页名 `page`、新页名 `newPage` 和未占用的文件名 `output`。在项目内的 `MCP输出` 目录检查副本，再到 Axure 打开查看。写操作会保留中间副本和记录。

## 哪些功能需要额外准备

- 读写已有工程不需要组件库。`get_component_catalog`、`build_document` 和 `append_components` 需要自行准备兼容的 `catalog/catalog.json` 及合法模板。清单的 `files` 包含 `blank`、`components`、`images`、`icons`，每项要有 `file` 和 `sha256`。模板内部记录结构须和 `src/composer.mjs` 兼容，任意同名文件无法代替。未随包分发 RP 工程、元件库或图标资源。
- 原生应用验收是可选的 Windows 高级功能。`get_native_environment` 可查缺项。需自行准备 RP 11 及其官方本机接口、带 pywin32 的 Python、Playwright 和 Chromium。`nativeDependencies` 的 `axure`、`python`、`playwright`、`browser` 分别指定应用程序、解释器、Playwright 模块目录及浏览器程序的绝对路径。未设置时不会自行安装。
- 后台验收会在单独的桌面上操作应用、打开副本并生成 HTML 和截图。只在明确同意后使用 `start_native_validation` 和 `allowBackgroundControls=true`，再按任务编号读取结果。遇到未知弹窗停止排查。截图和实际跳转仍需人工复核。
