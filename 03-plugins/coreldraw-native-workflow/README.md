# CorelDRAW 原生工作流 1.0.1

用于检查指定文档、另存 CDR 和导出当前页 PNG。软件需要在 Windows 注册 `CorelDRAW.Application.27`，这是插件用来找到对应版本的自动化接口名。其他版本须另行验证。

## 连接

在本目录使用选好的 Python 3.10 或更高版本环境。第一条准备依赖，第二条填入本地工具客户端。工作目录指向本目录。

```text
python -m pip install -r requirements.txt
python -B -X utf8 -u mcp/server.py
```

## 第一次试用

> 先调用 `get_workflow`，然后用 `health_check` 只读检查。告诉我是否找到对应版本。先不要调用 `start_connection`。

`start_connection` 可能打开软件。需要操作时，先确认没有阻塞的授权或恢复提示，再打开一份有权修改的副本，核对页面和尺寸。`save_document` 使用新文件名，`export_preview` 检查当前页。多页稿逐页核对，降版后的兼容性需在目标版本复验。

`run_script` 支持 Python 操作 CorelDRAW，代码能访问当前用户可访问的文件，默认关闭。见[权限和断开方式](../README.md)。
