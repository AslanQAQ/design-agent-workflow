# 版本记录

## plugins-v1.0.0 · 设计软件插件合集

2026 年 12 月 18 日。插件单独发包，主工作流仍为 v1.2.0。[下载页](https://github.com/AslanQAQ/design-agent-workflow/releases/tag/plugins-v1.0.0) · [接入和权限说明](03-plugins/README.md)

- 公开 Photoshop 1.3.2、Illustrator 1.4.1、CorelDRAW 1.0.1、Axure RP 11 0.3.2 的自研源码。按独立目录整理入口，通用脚本需主动开启，Axure 工程需先登记。
- 单独提供 PS 批量替换 1.3.4 满版商品主图示例。适合先用自带的商品表、图片和 PSD 模板试做。
- 两份文件的 SHA-256 校验值如下，可用来检查下载内容是否一致。

| 文件 | SHA-256 |
|---|---|
| [design-plugins-v1.0.0.zip](https://github.com/AslanQAQ/design-agent-workflow/releases/download/plugins-v1.0.0/design-plugins-v1.0.0.zip) | `e8a412f10d1e5609caa078bf6f0b7e9b3b7895604fe7b4bb760b4eb5ffa82b70` |
| [ps-batch-replace-1.3.4.zip](https://github.com/AslanQAQ/design-agent-workflow/releases/download/plugins-v1.0.0/ps-batch-replace-1.3.4.zip) | `68fd71dc519eea716d3520c7b6f7b6328c759a75fe83335efff9282320a2f92b` |

## v1.2.0 · 美工接单与交付质检

发布日期为 2026 年 12 月 18 日。本次公开版开始与主技能的版本号一致，从 v0.1 的 PPT 专项扩展到通用工作流。

- 保留技能名 `design-order-delivery`，更新技能入口、界面说明和三份参考，增补一份可独立使用的工作室流程，涵盖询单、报价、排期、制作、返修、核验、签收和售后。
- 新增乱序截图核对、开工前试用素材、构图选择、圈注意见定位及改前改后复查。补充印刷、包装、多页排版、透明素材、三维模型、CAD、公众号和交互等交付条件。
- 将专用目录、软件连接约定改写为按当前环境确认的操作步骤。原生重开、试改副本、核对同版预览与压缩包分别说明。保留 WPS 演示示例和首版下载。
- 升级时备份原有定制，再使用新的完整技能文件夹。无需同时装两个同名版本。包内提供流程说明，具体输出依赖各自的软件和授权素材。
- [下载 v1.2.0](https://github.com/AslanQAQ/design-agent-workflow/releases/tag/v1.2.0) 中的 `design-agent-workflow-v1.2.0.zip`。附件 SHA-256 为 `6fe09d259059d3fe64e0cec8853c1291077b8d250c37cb384a6792415f5cfb7b`。

## v0.1 · 首个公开版本

- 发布原创 PPT 交付工作流 `design-order-delivery` 和三份配套说明，涵盖需求交接、代表页和工程核对。
- 添加《快速开始》和《交稿前 5 项自检清单》。
- 读者附件为 `design-agent-workflow-v0.1.zip`。该 ZIP 已在独立项目中实际解压、生成短稿，并用 WPS 验证副本改字、换图、保存重开。
- 附件 SHA-256 为 `5795ca6545c12772036ded5504539ebb495a4aa0bc7003dfd75e63f805f20520`。
