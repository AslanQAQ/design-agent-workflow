# Photoshop 原生工作流 1.3.2

适合在已有的 PSD 上核对图层、保存新版本和导出预览。需要把商品表逐行套进模板时，优先选 [PS 批量替换读者包](https://github.com/AslanQAQ/design-agent-workflow/releases/download/plugins-v1.0.0/ps-batch-replace-1.3.4.zip)。两个工具有各自的版本号和使用范围。

## 连接

在 Windows 上准备桌面版 Photoshop 和 Python 3.10 或更高版本。在本目录选择自己的 Python 环境，依次使用以下命令。第一条给该环境准备依赖，第二条是填写到本地工具客户端的启动命令。

```text
python -m pip install -r requirements.txt
python -B -X utf8 -u mcp/server.py
```

客户端中把工作目录设为当前文件夹。若有多个 Python，填写安装依赖时所用解释器的完整路径。可用 [通用接入说明](../README.md) 核实启动方式。

## 第一次试用

> 先调用 `get_workflow`，再调用 `connection`，参数用 `{"action":"health_check"}`。只告诉我是否连上了已打开的 Photoshop，不要启动、打开文件或执行脚本。

准备好测试副本后，先自行打开 Photoshop，处理完弹窗。允许连接时，使用 `connection` 的 `start_connection` 动作。只有明确允许启动软件时才传 `allow_launch=true`。`document` 的 `action` 指定操作，`parameters` 放参数。完整清单见 `get_workflow` 的 `operations`。

打开已有稿件时用绝对路径核对目标。对新建且未保存的文档，只使用本次连接返回的编号。先检查，再另存 PSD 到新路径。核对图层、文字、尺寸和预览。长操作返回编号时按原编号查询，避免重复导出。

默认拒绝 `run_script`，包括通过 `document` 间接调用。需要使用自备 ExtendScript 时，先读[脚本权限说明](../README.md)。
