# 设计软件插件合集

如果你手里有一张商品表，想把名称、价格和照片逐行换进同一张 PSD，直接用 **[PS 批量替换 1.3.4](https://github.com/AslanQAQ/design-agent-workflow/releases/download/plugins-v1.0.0/ps-batch-replace-1.3.4.zip)**。解压后先读《快速开始》。里面有示例表格、分层模板和商品图片，可以先用示例试做两张。需要 Windows 桌面版 Photoshop。

如果你希望助手能操作自己的设计工程，先按软件选择下面一项。[下载四款插件源码](https://github.com/AslanQAQ/design-agent-workflow/releases/download/plugins-v1.0.0/design-plugins-v1.0.0.zip) 后，保留对应目录及许可文件。主技能 `design-order-delivery` 负责整理要求和验收，也可以单独使用。两个压缩包可分别下载。

| 你要做的事 | 先读这份说明 | 还要准备什么 |
|---|---|---|
| 核对 PSD、另存和导预览 | [Photoshop 1.3.2](photoshop-native-workflow/README.md) | Windows、Python、桌面版 Photoshop |
| 核对画板、文字和 AI 文件 | [Illustrator 1.4.1](illustrator-native-workflow/README.md) | Windows、Node.js、Python、外部桥接和 CEP 面板 |
| 检查 CDR、另存和导出 PNG | [CorelDRAW 1.0.1](coreldraw-native-workflow/README.md) | Windows、Python、提供对应自动化接口的 CorelDRAW |
| 在已有 RP 工程中改字或复制页面 | [Axure RP 11 0.3.2](axure-file-workflow/README.md) | Node.js、zee-rp 及 MCP SDK。应用内复验另有条件 |

## 接到你的助手

MCP 是让助手调用工具的通信协议。这四款都是在本机运行的 MCP 服务。需要支持本地命令和标准输入输出（stdio）的客户端。不要把整个包复制进设计软件的安装目录。

1. 先把压缩包完整解压到独立文件夹。检查源码与依赖，选择一款，按对应说明准备环境。先用自己有权处理的测试副本。
2. 在客户端添加本地工具，工作目录选含有该款插件 `.mcp.json` 的文件夹。清单是相对路径示例。若客户端不以这个文件夹解析相对路径，把工作目录、解释器、服务入口都填成绝对路径。先检查再信任工具，已有配置要保留。
3. 客户端会在后台启动命令并与它通信。单独打开命令后没有菜单很正常，它在等客户端发请求。可先让助手只检查工具是否出现。

> 只列出这个插件提供的工具，读取 get_workflow，说明能做什么、还缺什么。不要启动设计软件、修改文档或调用脚本。

例如 Photoshop 的命令是 `python`，参数依次是 `-B`、`-X`、`utf8`、`-u`、`mcp/server.py`，工作目录是 `photoshop-native-workflow`。如果客户端找不到 `python`，请在该客户端指定已装依赖的解释器路径。无需为此修改系统设置。

## 脚本权限和断开方式

- 普通工具已经能读写指定文件，有些操作会打开应用或生成副本。先核对目标和输出位置。客户端可能把调用参数和结果发送给所选模型，请自行核实素材和数据使用权限。
- Photoshop、CorelDRAW、Illustrator 默认拒绝通用 `run_script`，Illustrator 同时拒绝 `run_and_validate`。需要执行自备代码时，在服务入口文件名之后单独追加 `--allow-scripts` 并重启这个服务。代码按当前用户权限运行，可能改动其他文件。只给可信客户端启用，并在每次执行前核对代码。用完移除参数再重启服务。该开关不限制外部桥接或其他应用的权限。
- 出现超时先看原操作和已有输出，避免重复写入。停用时先等当前操作结束，保存自己的文档，然后在客户端断开并移除相应服务。保留工程和需要的记录，检查第三方桥接是否也需单独停止。

## 核对范围和许可

公开版在 Windows 的独立目录验证了四个服务的启动、工具列表与流程读取，检查了脚本限制和 Axure 的文件范围，并用空白 RP 文件复制了一页。各款软件的实际编辑、跨版本兼容和最终视觉效果，请用自己的副本核对。

原创插件代码、清单和程序读取的 `WORKFLOW.txt` 按 [MIT](LICENSES/MIT.txt) 提供。说明文档按 [CC BY 4.0](LICENSES/CC-BY-4.0.txt) 提供，请署名“设计 Agent 工作流贡献者”，注明[来源](https://github.com/AslanQAQ/design-agent-workflow)、许可及改动。PS 批量替换读者包按包内各项许可使用。设计软件、第三方依赖和商标归各自权利人所有。这些插件由社区独立维护。
