# Illustrator 原生工作流 1.4.1

适合已有 Illustrator 桌面环境的用户。可核对文档与画板、另存验证副本、检查原生对象和导出预览。完整绘图链路还需要 Illustrator 内的扩展面板和本机桥接服务。

## 准备三部分

1. Windows 上的 Node.js 22 或更高版本。客户端以本目录为工作目录，命令为 `node mcp/server.mjs`。只试工具发现和 `get_workflow` 时可以先不接 Illustrator。
2. 本机需要 [Illustrator MCP Bridge 对照版本](https://github.com/wangpolanshan/illustrator-mcp-bridge/tree/00762b9648684ff3a915334d44c54a838219b48f) 或已验证兼容的部署。该项目的 CEP 扩展负责在 Illustrator 内执行命令。请自行核对来源、使用条件和系统变更，尤其注意上游安装步骤可能启用 CEP 开发模式。此处只提供连接代码与按需服务入口 `helper/service.py`，不分发上游程序、面板或个人连接配置。
3. 窗口诊断和图片检查使用 `python` 调用。用已选好的 Python 3.10 或更高版本环境，在本目录执行 `python -m pip install -r requirements.txt`。这一步仅准备辅助依赖。若使用本包的按需服务，其指定的 Python 还必须能导入上游 `illustrator_mcp`。

## 先手动验证

按上游说明完成配置。连接信息由本机部署提供，预期位置为 `%LOCALAPPDATA%/IllustratorMCP/config.json`。请勿把该文件、连接口令或带私密信息的诊断结果发给别人。打开软件，确认扩展面板和本地服务均已运行。

> 先用 `get_workflow` 和 `health_check` 检查桥接、面板及 Illustrator 脚本响应。只报告到哪一层，不写文档，不重复启动服务。

## 可选的按需启动

以下参数均放在 `mcp/server.mjs` 后，每项作为一个完整参数传入客户端。用自己的路径替换尖括号部分。

- `--bridge-python=<解释器绝对路径>` 只在需要由本包启动桥接时提供。解释器需已装好上游模块。服务仅监听本机，配置由上游提供。已有兼容服务可复用。
- `--illustrator-exe=<Illustrator.exe 的绝对路径>` 用于核对允许打开的程序。仅适配经过检查的 Windows 公共开始菜单 `Adobe Illustrator 2026.lnk`。仍会检查注册路径、Adobe 产品信息、快捷方式目标与工作目录。其他版本请自己打开主程序。
- 在允许连接后调用 `start_connection`。仅在明确同意打开软件时传 `openIllustrator=true`。之后再调用 `health_check`。如果已经看到软件窗口但面板未接通，先排查面板，避免反复打开。`stop_connection` 只请求本包启动的空闲桥接退出。

`run_script` 和 `run_and_validate` 受[脚本开关](../README.md)控制。此开关只限制本工具的两个通用接口，不改变上游服务本身的权限。预览导出超时先用原 `exportId` 查 `export_raster_status`。导出成功后仍需打开源稿检查文字和画板。
