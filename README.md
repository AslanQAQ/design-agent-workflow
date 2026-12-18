# 设计 Agent 工作流

**把客户的聊天、原稿和一轮轮修改意见，整理成能继续编辑和交付的设计稿。**

这里提供中文技能 `design-order-delivery`，适合自己接单的设计师和小型工作室。你可以只让助手判断能不能接、帮你看稿，也可以在已连接设计软件的环境里完成制作和返修。

**[下载完整工作流 v1.2.0](https://github.com/AslanQAQ/design-agent-workflow/releases/download/v1.2.0/design-agent-workflow-v1.2.0.zip)**　·　[快速开始](快速开始.md)　·　[版本记录](CHANGELOG.md)　·　[保留的 PPT 首版](https://github.com/AslanQAQ/design-agent-workflow/releases/tag/v0.1)

**[四套设计软件插件与接入说明](03-plugins/README.md)**　·　[下载插件合集](https://github.com/AslanQAQ/design-agent-workflow/releases/download/plugins-v1.0.0/design-plugins-v1.0.0.zip)　·　[下载 PS 批量替换 1.3.4](https://github.com/AslanQAQ/design-agent-workflow/releases/download/plugins-v1.0.0/ps-batch-replace-1.3.4.zip)

工作流和插件分开下载。只想用商品表批量套图，选 PS 批量替换包，内含示例表格和分层模板。

解压后把整个 `design-order-delivery` 文件夹交给能读取本地文件的助手，先给它一份有权处理的材料。已经安装过旧版时，先备份自己的改动，避免在同一位置同时启用两份同名技能。

> 请读 design-order-delivery/SKILL.md。这几张截图是不同轮次的意见。先告诉我客户要改的是哪版、哪一页、哪个位置，哪些内容要保留。只分析，先别改文件。

## 这次要解决什么

| 你手里的事 | 工作流会帮你检查 | 直接看 |
|---|---|---|
| 客户只说了一句“这个能做吗” | 交什么、差什么、什么会影响价格或交期 | [询单到售后](01-workflow-core/skills/design-order-delivery/references/studio-workflow.md) |
| 要做一套海报、包装、画册或演示稿 | 试用最难处理的素材，先看一处能决定整套方向的实际输出 | [按品类开工](01-workflow-core/skills/design-order-delivery/references/order-types.md) |
| 收到几张圈注截图，前后似乎矛盾 | 对上实际被评版本，定位到字、图层或轮廓，核对相邻保留区 | [参考、审稿与返修](01-workflow-core/skills/design-order-delivery/references/visual-review.md) |
| 要交可编辑工程、预览和生产文件 | 逐件核实采用版，重开原生文件，用副本试改，检查交付包 | [源文件与交付验证](01-workflow-core/skills/design-order-delivery/references/delivery-checks.md) |

## 先试一个小任务

拿一份自己的旧稿，让助手只检查一页。看它能否指出客户标注的位置、对应的原话，以及改动会影响什么。确认理解一致后，再让它在副本上试改。要试 PPT，可直接用 [WPS 示例](02-by-software/wps-ppt/快速开始.md) 和 [交稿前 5 项检查](02-by-software/wps-ppt/交稿前5项自检清单.md)。

工作流入口是 [SKILL.md](01-workflow-core/skills/design-order-delivery/SKILL.md)。四份配套说明都在技能文件夹内，可以随文件夹一起使用。工作流提供做事方法和检查标准。[插件目录](03-plugins/README.md)提供 Photoshop、Illustrator、CorelDRAW 和 Axure RP 11 的连接工具源码。制作软件、外部依赖与素材需自行准备。无法打开原生文件时，只能报告已有证据能支持的结论。

## 使用与署名

个人学习、团队协作和收费设计项目都可以使用。技能文件夹内的原创内容采用 MIT 许可，分发时保留版权和许可声明。教程、检查表等原创文档采用 CC BY 4.0，分享或改编时请署名、附许可链接并说明改动。第三方工具和素材遵循各自许可。[查看许可范围与署名方式](LICENSE)
